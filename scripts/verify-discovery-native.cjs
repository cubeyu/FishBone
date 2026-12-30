'use strict'

/** Discovery end-to-end probe: real Electron IPC, React and SQLite; fake GitHub/custom HTTPS only. */
const { app, BrowserWindow, session, dialog, safeStorage, net } = require('electron')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const https = require('node:https')
const { EventEmitter } = require('node:events')
const { Readable } = require('node:stream')
const { setTimeout: wait } = require('node:timers/promises')
const { normalizeRule } = require('../dist/shared/discovery-engine.js')
process.on('unhandledRejection', (error) => { console.error('UNHANDLED', error?.stack || error); app.exit(1) })

const OUT = process.env.FISHBONE_DISCOVERY_SCREENSHOTS || ''
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-discovery-native-'))
const profile = path.join(tmp, 'profile')
const projects = path.join(tmp, 'projects')
fs.mkdirSync(profile); fs.mkdirSync(projects)
const ruleIconPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='
const ruleIconPath = path.join(tmp, 'rule-icon.png')
fs.writeFileSync(ruleIconPath, Buffer.from(ruleIconPng, 'base64'))
let openDialogResult = null
app.setPath('userData', profile)
Object.assign(process.env, { HOME: profile, USERPROFILE: profile, FISHBONE_USER_DATA: profile, FISHBONE_ALLOW_MULTI: '1', FISHBONE_TELEMETRY: 'off' })
delete process.env.VITE_DEV_SERVER_URL
fs.writeFileSync(path.join(profile, 'settings.json'), JSON.stringify({ language: 'zh-CN', defaultProjectDir: projects }))
fs.writeFileSync(path.join(profile, 'mcp.json'), JSON.stringify({ enabled: false, http: { enabled: false } }))
if (process.platform === 'darwin') app.setActivationPolicy('prohibited')
// Headless native probes use the per-profile 0600 fallback cipher; interactive builds keep safeStorage.
// This avoids a macOS keychain prompt blocking the automated test before any UI work can happen.
try { Object.defineProperty(safeStorage, 'isEncryptionAvailable', { configurable: true, value: () => false }) } catch { /* fall through to the real keychain if the method cannot be overridden */ }

const requests = []
const requestHeaders = []
const xPages = []
const xSessions = []
let testingBooks = false
let testingNotesLogin = false
let notesLoginSession
const bookVisits = []
// Use real isolated Chromium profiles and DOM rendering without contacting X.
app.on('session-created', ses => {
  if (testingNotesLogin && !ses.storagePath) {
    ses.protocol.handle('https', request => {
      if (request.url !== 'https://www.xiaohongshu.com/login') return new Response(null, { status: 404 })
      notesLoginSession = ses
      return new Response('<!doctype html><meta charset="utf-8"><title>登录测试</title>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    })
    return
  }
  if (testingBooks && !ses.storagePath) {
    ses.resolveHost = async () => ({ endpoints: [{ address: '93.184.216.34', family: 'ipv4' }] })
    ses.protocol.handle('https', request => {
      const url = new URL(request.url)
      if (url.origin !== 'https://books.toscrape.com') return new Response(null, { status: 403 })
      bookVisits.push(url.pathname)
      const title = url.pathname === '/' ? 'Native test book' : 'Travel guide'
      return new Response(`<section><article class="product_pod"><h3><a href="/catalogue/test_45/index.html?ref=feed">${title}</a></h3><p class="price_color">£12</p></article>
        <article class="product_pod"><h3><a href="https://example.org/catalogue/wrong/index.html">Wrong origin</a></h3></article></section>`,
        { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
    })
    return
  }
  if (!ses.storagePath?.includes('discovery-x-')) return
  ses.resolveHost = async () => ({ endpoints: [{ address: '93.184.216.34', family: 'ipv4' }] })
  xSessions.push(ses)
  const handle = xSessions.length === 1 ? 'Alice' : 'Bob'
  ses.protocol.handle('https', request => {
    const url = new URL(request.url)
    if (url.origin !== 'https://x.com') return new Response(null, { status: 403 })
    const route = url.pathname
    xPages.push([handle, route])
    let html = `<a data-testid="AppTabBar_Profile_Link" href="/${handle}">Profile</a><main data-testid="primaryColumn">`
    if (route === '/i/flow/login') html += '<script>history.replaceState(null, "", "/home")</script>'
    else if (route === `/${handle}/lists`) html += '<a href="/i/lists/55">我的技术列表</a>'
    else if (route === `/${handle}/media`) html += '<a href="/Dev_1/status/321/photo/1"><img alt="媒体配图"></a>'
    else {
      if (route === '/i/bookmarks') html += '<a href="/i/bookmarks/42">稍后阅读</a><a href="https://example.org/i/bookmarks/1">外站</a>'
      if (route === '/home') html += '<div role="tablist"><button role="tab" aria-selected="true">For you</button><button role="tab" aria-selected="false" onclick="this.setAttribute(\'aria-selected\',\'true\'); document.querySelector(\'article span\').innerText=\'关注动态\'">Following</button></div>'
      const post = (id) => `<article data-testid="tweet"><a href="/Dev_1/status/${id}"><time datetime="2026-01-02T03:04:05Z"></time></a><span data-testid="tweetText">${handle} ${route} 第 ${id} 条</span></article>`
      html += `<article data-testid="tweet"><a href="https://evil.example/Dev_1/status/555"><time></time></a></article>`
      html += Array.from({ length: 12 }, (_, index) => post(100 + index)).join('')
      html += `<div style="height:200vh"></div><script>addEventListener('scroll',()=>document.querySelector('main').insertAdjacentHTML('beforeend',${JSON.stringify(post(112))}),{once:true})</script>`
    }
    return new Response(html + '</main>', { headers: { 'Content-Type': 'text/html; charset=utf-8' } })
  })
})
let consent = false
const dialogCalls = []
const github = {
  hello: { id: 1296269, name: 'Hello-World', full_name: 'octocat/Hello-World', owner: { login: 'octocat' }, stargazers_count: 4093, forks_count: 8141, language: null, description: 'My first repository on GitHub!', html_url: 'https://github.com/octocat/Hello-World', updated_at: '2026-12-21T12:00:00Z', default_branch: 'master' },
  cli: { id: 212613049, name: 'cli', full_name: 'cli/cli', owner: { login: 'cli' }, stargazers_count: 47679, forks_count: 9537, language: 'Go', description: 'GitHub CLI', html_url: 'https://github.com/cli/cli', updated_at: '2026-12-20T12:00:00Z', default_branch: 'trunk' },
  react: { id: 10270250, name: 'react', full_name: 'facebook/react', owner: { login: 'facebook' }, stargazers_count: 241000, forks_count: 49800, language: 'JavaScript', description: 'The library for web and native user interfaces.', html_url: 'https://github.com/facebook/react', updated_at: '2026-12-19T12:00:00Z', default_branch: 'main' },
}
const readmeText = ['# Hello World', '', 'This README belongs only to octocat/Hello-World.', '', '- **Safe link**: [GitHub](https://github.com/octocat/Hello-World)', '', '<p><strong>HTML content</strong> · <a href="https://github.com/octocat/Hello-World">repository</a></p>', '', '```ts', 'const answer = 42', '```'].join('\n')
const releases = [
  { tag_name: 'v1.0.0', published_at: '2025-01-02T00:00:00Z', body: 'First release' },
  { tag_name: 'v1.0.1', published_at: '2025-02-03T00:00:00Z', body: 'Second release' },
]
const issues = [
  { number: 101, title: 'Fix docs', created_at: '2025-01-02T00:00:00Z', comments: 3, labels: [{ name: 'bug' }] },
  { number: 102, title: 'Add example', created_at: '2025-01-03T00:00:00Z', comments: 1, labels: [{ name: 'docs' }] },
  { number: 103, title: 'Improve setup', created_at: '2025-01-04T00:00:00Z', comments: 0, labels: [{ name: 'enhancement' }] },
  { number: 104, title: 'PR should not show', created_at: '2025-01-05T00:00:00Z', comments: 0, labels: [], pull_request: {} },
  { number: 105, title: 'PR hidden too', created_at: '2025-01-06T00:00:00Z', comments: 0, labels: [], pull_request: {} },
]
function sendFake(cb, status, payload, extra = {}) {
  const res = Readable.from([Buffer.from(JSON.stringify(payload ?? {}))])
  res.statusCode = status; res.headers = { 'content-type': 'application/json', ...extra }
  process.nextTick(() => cb(res))
}
const originalGet = https.get
const bookIcon = 'https://images.example.org/catalogue-icon.png'
let bookIconRequests = 0
https.get = function (input, options, callback) {
  const url = new URL(String(input))
  if (url.href === bookIcon) {
    bookIconRequests++
    const response = Readable.from([Buffer.from(ruleIconPng, 'base64')])
    response.statusCode = 200
    response.headers = { 'content-type': 'image/png' }
    process.nextTick(() => callback(response))
    return new EventEmitter()
  }
  requests.push(url.href)
  requestHeaders.push({ url: url.href, headers: options && typeof options === 'object' ? (options.headers || {}) : {} })
  const cb = typeof options === 'function' ? options : callback
  const ev = new EventEmitter()
  if (url.hostname === 'api.github.com') {
    const p = url.pathname
    if (p === '/search/repositories') {
      const q = url.searchParams.get('q') || ''; const page = url.searchParams.get('page') || '1'
      if (q.includes('Hello-World')) { sendFake(cb, 200, { items: [github.hello] }); return ev }
      if (page === '1') { const next = new URL(url.href); next.searchParams.set('page', '2'); sendFake(cb, 200, { items: [github.hello, github.cli] }, { link: '<' + next.href + '>; rel="next"' }); return ev }
      sendFake(cb, 200, { items: [github.react] }); return ev
    }
    if (p === '/user/starred') { sendFake(cb, 200, [github.hello]); return ev }
    if (p === '/user/repos') { sendFake(cb, 200, [github.cli, github.react]); return ev }
    if (p === '/repos/octocat/Hello-World') { sendFake(cb, 200, github.hello); return ev }
    if (p === '/repos/octocat/Hello-World/readme') { sendFake(cb, 200, { encoding: 'base64', content: Buffer.from(readmeText).toString('base64') }); return ev }
    if (p === '/repos/octocat/Hello-World/releases') { sendFake(cb, 200, releases); return ev }
    if (p === '/repos/octocat/Hello-World/issues') { sendFake(cb, 200, issues); return ev }
    sendFake(cb, 404, { message: 'Not Found' }); return ev
  }
  if (url.hostname === 'edith.xiaohongshu.com') {
    xhsRequests.push({ url: url.href, method: 'GET', headers: options && typeof options === 'object' ? (options.headers || {}) : {}, body: '' })
    if (url.pathname === '/api/sns/web/v2/comment/page') { sendFake(cb, 200, { code: 0, success: true, data: { comments: [{ id: 'c1', content: '这套分类方法很实用', user_info: { nickname: '评论者' }, like_count: '3', create_time: 1767139200 }] } }); return ev }
    if (url.pathname === '/api/sns/web/v2/user/me') { sendFake(cb, 200, { code: 0, success: true, data: { guest: false, user_id: 'me-uid', nickname: '小红书账号' } }); return ev }
    if (url.pathname === '/api/sns/web/v2/note/collect/page') {
      const cursor = url.searchParams.get('cursor') || ''
      if (cursor === 'saved-next') sendFake(cb, 200, { code: 0, success: true, data: { notes: [xhsSavedNote2], cursor: '', has_more: false } })
      else sendFake(cb, 200, { code: 0, success: true, data: { notes: [xhsSavedNote], cursor: 'saved-next', has_more: true } })
      return ev
    }
    if (url.pathname === '/api/sns/web/v1/note/like/page') { sendFake(cb, 200, { code: 0, success: true, data: { notes: [xhsLikedNote], cursor: '', has_more: false } }); return ev }
    if (url.pathname === '/api/sns/web/v1/board/user') { sendFake(cb, 200, { code: 0, success: true, data: { board_count: xhsBoards.length, boards: xhsBoards } }); return ev }
    sendFake(cb, 404, { code: 404, success: false }); return ev
  }
  if (url.hostname === 'example.org') {
    if (!consent) { sendFake(cb, 403, { error: 'consent required' }); return ev }
    if (url.pathname === '/items') { sendFake(cb, 200, { items: [{ id: 'demo-1', title: '示例条目', author: '测试作者', metric: '7' }] }); return ev }
    if (url.pathname === '/items/demo-1') { sendFake(cb, 200, { data: { id: 'demo-1', title: '示例条目', author: '测试作者', metric: '7' } }); return ev }
    sendFake(cb, 404, {}); return ev
  }
  sendFake(cb, 404, {}); return ev
}
const xhsRequests = []
const xhsMediaFetches = []
const mediaCacheRoot = path.join(projects, 'Asset', 'Find')
const favoritesFile = path.join(mediaCacheRoot, 'favorites.json')
const cachedMediaFiles = () => fs.existsSync(mediaCacheRoot)
  ? fs.readdirSync(mediaCacheRoot, { withFileTypes: true }).filter(entry => entry.isDirectory())
      .flatMap(entry => fs.readdirSync(path.join(mediaCacheRoot, entry.name)).map(name => ({ dir: entry.name, name, size: fs.statSync(path.join(mediaCacheRoot, entry.name, name)).size })))
  : []
const xhsFeed = { id: '67fca12045', model_type: 'note', xsec_token: 'xsec-feed-token', xsec_source: 'pc_feed', note_card: { type: 'normal', title: '如何搭建自己的设计素材库', display_title: '如何搭建自己的设计素材库', desc: '搜索摘要', user: { nickname: '示例作者', avatar: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' }, interact_info: { liked_count: '1.2万', collected_count: '348', comment_count: '12' }, cover: { width: 360, height: 480, url_default: 'http://sns-webpic-qc.xhscdn.com/2026/cover-1.png' } } }
const xhsSearch = { ...xhsFeed, id: '67fca12046', xsec_token: 'xsec-search-token', xsec_source: 'pc_search', note_card: { ...xhsFeed.note_card, type: 'video', title: '设计素材库：搜索结果', display_title: '设计素材库：搜索结果', cover: { width: 360, height: 480, url_default: 'http://sns-webpic-qc.xhscdn.com/2026/cover-2.png' } } }
const xhsSavedNote = { note_id: '67fca12047', display_title: '我的收藏笔记', type: 'normal', xsec_token: 'saved-token', user: { user_id: 'author-2', nickname: '收藏作者', avatar: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' }, interact_info: { liked_count: '42', collected_count: '3', comment_count: '1' }, cover: { url: 'http://sns-webpic-qc.xhscdn.com/2026/cover-1.png', width: 360, height: 480 } }
const xhsSavedNote2 = { ...xhsSavedNote, note_id: '67fca12049', display_title: '我的收藏笔记二', xsec_token: 'saved-token-2', cover: { ...xhsSavedNote.cover, url: 'http://sns-webpic-qc.xhscdn.com/2026/cover-2.png' } }
const xhsLikedNote = { note_id: '67fca12048', display_title: '我的点赞笔记', type: 'video', xsec_token: 'liked-token', user: { user_id: 'author-3', nickname: '点赞作者', avatar: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' }, interact_info: { liked_count: '99' }, cover: { url: 'http://sns-webpic-qc.xhscdn.com/2026/cover-2.png', width: 360, height: 480 } }
const xhsBoards = [{ id: 'board-1', name: '我的专辑一', desc: '示例专辑', total: 12, images: ['http://sns-webpic-qc.xhscdn.com/2026/cover-1.png'], user: { userid: 'me-uid', nickname: '小红书账号', images: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' } }, { id: 'board-2', name: '我的专辑二', desc: '示例专辑', total: 3, images: ['http://sns-webpic-qc.xhscdn.com/2026/cover-2.png'], user: { userid: 'me-uid', nickname: '小红书账号', images: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' } }]
const xhsGuestEncrypted = 'Z3Vlc3QtZW5jcnlwdGVkLW5vdGUtaWQ='
const xhsGuestDecrypted = '69df23e200000000230121a6'
const xhsGuestNote = { modelType: 'note', note: { id: xhsGuestEncrypted, title: '公开搜索：设计素材库', desc: '公开搜索摘要：素材库整理方法。', type: 'normal', likedCount: '321', collectedCount: '12', commentsCount: '5', sharedCount: '1', timestamp: 1767225600, tagList: [{ name: '设计' }], imagesList: [{ url: 'http://sns-webpic-qc.xhscdn.com/2026/cover-1.png', urlSizeLarge: 'http://sns-webpic-qc.xhscdn.com/2026/cover-1.png', width: 360, height: 480 }], user: { userid: 'guest-user', nickname: '公开作者', images: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' } } }
const xhsGuestVideoEncrypted = 'Z3Vlc3QtdmlkZW8tZW5jcnlwdGVkLW5vdGUtaWQ='
const xhsGuestVideoDecrypted = '69df23e200000000230121a7'
const xhsGuestVideo = { modelType: 'note', note: { id: xhsGuestVideoEncrypted, title: '公开搜索：视频素材库', desc: '公开搜索摘要：视频剪辑方法。', type: 'video', likedCount: '88', collectedCount: '6', commentsCount: '2', sharedCount: '1', timestamp: 1767225600, tagList: [{ name: '视频' }], imagesList: [{ url: 'http://sns-webpic-qc.xhscdn.com/2026/cover-2.png', urlSizeLarge: 'http://sns-webpic-qc.xhscdn.com/2026/cover-2.png', width: 360, height: 480 }], user: { userid: 'guest-video-user', nickname: '视频作者', images: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' } } }
const xhsExploreFeeds = [
  { id: '6aeeaa370000000006021a58', modelType: 'note', xsecToken: 'explore-token-1', noteCard: { type: 'normal', displayTitle: '匿名推荐：设计灵感', user: { nickname: '探索作者', nickName: '探索作者', avatar: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' }, interactInfo: { likedCount: '77' }, cover: { width: 360, height: 480, urlDefault: 'http://sns-webpic-qc.xhscdn.com/2026/cover-1.png', infoList: [] } } },
  { id: '6aeeaa370000000006021a59', modelType: 'note', xsecToken: 'explore-token-2', noteCard: { type: 'video', displayTitle: '匿名推荐：视频灵感', user: { nickname: '探索作者', nickName: '探索作者', avatar: 'https://sns-avatar-qc.xhscdn.com/2026/avatar.png' }, interactInfo: { likedCount: '88' }, cover: { width: 360, height: 480, urlDefault: 'http://sns-webpic-qc.xhscdn.com/2026/cover-2.png', infoList: [] } } },
]
const xhsExploreHtml = '<!doctype html><script>window.__INITIAL_STATE__=' + JSON.stringify({ feed: { feeds: xhsExploreFeeds } }) + ';</script>'
const xhsExploreChannelHtml = xhsExploreHtml.replace('匿名推荐：设计灵感', '穿搭频道：设计灵感').replace('匿名推荐：视频灵感', '穿搭频道：视频灵感')
https.request = function (input, options, callback) {
  const url = new URL(String(input)); const cb = typeof options === 'function' ? options : callback; const opts = options && typeof options === 'object' ? options : {}
  const ev = new EventEmitter(); let body = ''; let ended = false
  ev.write = (chunk) => { body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk); return true }
  ev.end = (chunk) => {
    if (chunk) body += Buffer.isBuffer(chunk) ? chunk.toString('utf8') : String(chunk)
    if (ended) return ev; ended = true
    requests.push(url.href); xhsRequests.push({ url: url.href, method: opts.method || 'GET', headers: opts.headers || {}, body })
    const payload = body ? JSON.parse(body) : {}
    if (url.pathname === '/api/sns/web/v1/homefeed') sendFake(cb, 200, { code: 0, success: true, data: { items: [xhsFeed], cursor_score: 'cursor-2' } })
    else if (url.pathname === '/api/sns/web/v1/search/notes') sendFake(cb, 200, { code: 0, success: true, data: { items: [xhsSearch], has_more: false } })
    else if (url.pathname === '/api/sns/web/v1/feed') {
      const found = payload.source_note_id === xhsSearch.id ? xhsSearch : xhsFeed
      const videoNote = found.id === xhsSearch.id
      const card = {
        ...found.note_card, title: found.note_card.title, desc: '详情正文：从素材收集到分类的完整流程。',
        ip_location: '上海', time: 1767225600000,
        interact_info: { ...found.note_card.interact_info, share_count: '7' },
        tag_list: [{ name: '设计' }, { name: '素材库' }],
        image_list: videoNote
          ? [{ url_default: 'https://sns-webpic-qc.xhscdn.com/2026/cover-2.png', width: 360, height: 480 }]
          : [{ url_default: 'https://sns-webpic-qc.xhscdn.com/2026/cover-1.png', width: 360, height: 480 }, { url_default: 'https://sns-webpic-qc.xhscdn.com/2026/cover-2.png', width: 360, height: 480 }],
        ...(videoNote ? { video: { capa: { duration: 2 }, media: { stream: {
          EF5: [{ stream_type: 3117, stream_desc: 'WEB_720P_3117', format: 'fmp4', width: 1280, height: 720, audio_codec: '', audio_channels: 0, default_stream: 1, quality_type: 'HD', master_url: 'https://sns-video-qc.xhscdn.com/stream/xhs-video-fmp4.m4s', backup_urls: [] }],
          EF4: [{ stream_type: 259, stream_desc: 'WEB_259', format: 'mp4', width: 1280, height: 720, duration: 2000, audio_codec: 'aac', audio_channels: 2, audio_bitrate: 64032, default_stream: 0, quality_type: 'HD', master_url: 'https://sns-video-qc.xhscdn.com/stream/xhs-video.mp4', backup_urls: ['https://sns-bak-v1.xhscdn.com/stream/xhs-video-backup.mp4'] }],
        } } } } : {}),
      }
      sendFake(cb, 200, { code: 0, success: true, data: { items: [{ id: found.id, model_type: 'note', note_card: card }] } })
    } else if (url.pathname === '/api/sns/web/v2/comment/page') sendFake(cb, 200, { code: 0, success: true, data: { comments: [{ id: 'c1', content: '这套分类方法很实用', user_info: { nickname: '评论者' }, like_count: '3', create_time: 1767139200 }] } })
    else if (url.pathname === '/api/sns/web/v2/user/me') sendFake(cb, 200, { code: 0, success: true, data: { guest: false, user_id: 'me-uid', nickname: '小红书账号' } })
    else if (url.pathname === '/api/sns/web/v2/note/collect/page') sendFake(cb, 200, { code: 0, success: true, data: { notes: [xhsSavedNote], cursor: '', has_more: false } })
    else if (url.pathname === '/api/sns/web/v1/note/like/page') sendFake(cb, 200, { code: 0, success: true, data: { notes: [xhsLikedNote], cursor: '', has_more: false } })
    else if (url.pathname === '/api/sns/web/v1/board/user') sendFake(cb, 200, { code: 0, success: true, data: { board_count: xhsBoards.length, boards: xhsBoards } })
    else if (url.hostname === 'bws.xiaohongshu.com' && url.pathname === '/api/growth/browser/search/result') sendFake(cb, 200, { code: 0, success: true, data: { items: [xhsGuestNote, xhsGuestVideo, { modelType: 'ads', ads: { adTag: '广告' } }] } })
    else if (url.hostname === 'bws.xiaohongshu.com' && url.pathname === '/api/growth/resource/decrypt') sendFake(cb, 200, { code: 0, success: true, data: { resourceId: payload.resourceId === xhsGuestVideoEncrypted ? xhsGuestVideoDecrypted : xhsGuestDecrypted } })
    else sendFake(cb, 404, { code: 404, success: false })
    return ev
  }
  return ev
}
Object.defineProperty(dialog, 'showMessageBox', { configurable: true, value: async (...args) => { dialogCalls.push(args); return { response: consent ? 1 : 0 } } })
Object.defineProperty(dialog, 'showOpenDialog', { configurable: true, value: async () => openDialogResult ?? { canceled: true, filePaths: [] } })

let mediaServerUrl = ''
let mediaServerReady
app.whenReady().then(async () => {
  const mediaServer = http.createServer((request, response) => {
    const name = request.url === '/media/xhs-video.mp4' ? 'xhs-video.mp4' : request.url === '/media/xhs-cover-2.png' ? 'xhs-cover-2.png' : 'xhs-cover-1.png'
    const file = path.join(__dirname, 'fixtures', name)
    const size = fs.statSync(file).size
    const type = name.endsWith('.mp4') ? 'video/mp4' : 'image/png'
    const range = /^bytes=(\d+)-(\d*)$/.exec(request.headers.range || '')
    if (range) {
      const start = Number(range[1]), end = range[2] ? Math.min(Number(range[2]), size - 1) : size - 1
      response.writeHead(206, { 'content-type': type, 'content-length': end - start + 1, 'content-range': `bytes ${start}-${end}/${size}`, 'accept-ranges': 'bytes' })
      fs.createReadStream(file, { start, end }).pipe(response)
    } else {
      response.writeHead(200, { 'content-type': type, 'content-length': size, 'accept-ranges': 'bytes' })
      fs.createReadStream(file).pipe(response)
    }
  })
  await new Promise(resolve => mediaServer.listen(0, '127.0.0.1', resolve))
  mediaServerUrl = `http://127.0.0.1:${mediaServer.address().port}`
  mediaServerReady = Promise.resolve()
  session.defaultSession.webRequest.onBeforeRequest({ urls: ['https://*/*', 'http://*/*'] }, (details, done) => {
    const target = new URL(details.url)
    if (details.url.startsWith(mediaServerUrl + '/media/')) return done({})
    if (target.protocol === 'https:' && (target.hostname === 'xhscdn.com' || target.hostname.endsWith('.xhscdn.com'))) {
      const name = target.pathname.includes('video') ? 'xhs-video.mp4' : target.pathname.includes('cover-2') ? 'xhs-cover-2.png' : 'xhs-cover-1.png'
      return done({ redirectURL: `${mediaServerUrl}/media/${name}` })
    }
    done({ cancel: true })
  })
})
// Cache downloads run through the main-process fetch stub. Stream them slowly so the renderer's byte progress is observable.
function mediaFetchResponse(buffer, type, slow) {
  const headers = { 'content-type': type, 'content-length': String(buffer.length) }
  if (!slow) return new Response(buffer, { status: 200, headers })
  const chunkSize = Math.max(1, Math.ceil(buffer.length / 12))
  const body = new ReadableStream({
    async start(controller) {
      for (let offset = 0; offset < buffer.length; offset += chunkSize) {
        await wait(80)
        controller.enqueue(new Uint8Array(buffer.subarray(offset, offset + chunkSize)))
      }
      controller.close()
    },
  })
  return new Response(body, { status: 200, headers })
}
const originalFetch = globalThis.fetch
globalThis.fetch = (input, init) => {
  const url = String(input)
  if (/^https?:\/\/[^/]*xhscdn\.com\//i.test(url)) {
    xhsMediaFetches.push(url)
    const slow = !!(init && init.headers)
    if (url.includes('video')) return Promise.resolve(mediaFetchResponse(fs.readFileSync(path.join(__dirname, 'fixtures', 'xhs-video.mp4')), 'video/mp4', slow))
    const file = url.includes('avatar') ? 'xhs-avatar.png' : url.includes('cover-2') ? 'xhs-cover-2.png' : 'xhs-cover-1.png'
    return Promise.resolve(mediaFetchResponse(fs.readFileSync(path.join(__dirname, 'fixtures', file)), 'image/png', slow))
  }
  return originalFetch(input, init)
}
const originalNetFetch = net.fetch
net.fetch = (input, init) => {
  const url = String(input)
  const target = new URL(url)
  if (target.origin === 'https://www.xiaohongshu.com' && target.pathname === '/explore') {
    throw new Error('XHS guest explore must use the warmed anonymous session, not net.fetch')
  }
  return originalNetFetch.call(net, input, init)
}
require('../dist/main/main.js')

async function until(label, read, ms = 20000) {
  const deadline = Date.now() + ms; let lastError = null
  while (Date.now() < deadline) { try { const value = await read(); if (value) return value } catch (error) { lastError = error }; await wait(60) }
  throw new Error('TIMEOUT ' + label + (lastError ? ' :: ' + lastError.message : ''))
}
;(async () => {
  await app.whenReady()
  // Guest explore now warms an isolated anonymous session first; seed its cookies and stub
  // session.fetch so the native probe exercises the same session-bound SSR path as production.
  const guestSession = session.fromPartition('xhs-guest-explore')
  await guestSession.cookies.set({ url: 'https://www.xiaohongshu.com', name: 'a1', value: 'native-guest-a1' })
  await guestSession.cookies.set({ url: 'https://www.xiaohongshu.com', name: 'web_session', value: 'native-guest-session' })
  const originalGuestFetch = guestSession.fetch.bind(guestSession)
  guestSession.fetch = (input, init) => {
    const url = String(input)
    const target = new URL(url)
    if (target.origin === 'https://www.xiaohongshu.com' && target.pathname === '/explore') {
      assert.equal(init?.credentials, 'include', 'guest explore SSR uses the anonymous guest session cookies')
      requests.push(url)
      const html = target.searchParams.get('channel_id') === 'homefeed.fashion_v3' ? xhsExploreChannelHtml : xhsExploreHtml
      return Promise.resolve(new Response(html, { status: 200, headers: { 'content-type': 'text/html; charset=utf-8' } }))
    }
    return originalGuestFetch(input, init)
  }
  await mediaServerReady
  const main = await until('main window', () => BrowserWindow.getAllWindows().find((win) => win.webContents.getURL().endsWith('/index.html') && !win.webContents.isLoading()))
  const ui = async (script) => { try { return await main.webContents.executeJavaScript(script) } catch (error) { console.error('UI SCRIPT FAILED:', script); throw error } }
  const shot = async (name) => { if (!OUT) return; fs.mkdirSync(OUT, { recursive: true }); await wait(360); fs.writeFileSync(path.join(OUT, name + '.png'), (await main.webContents.capturePage()).toPNG()) }
  const click = async (selector) => { await until('clickable ' + selector, () => ui('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); return !!el && !el.disabled })()')); await ui('document.querySelector(' + JSON.stringify(selector) + ').click()') }
  const clickText = async (selector, text) => { const ok = await ui('(() => { const nodes = [...document.querySelectorAll(' + JSON.stringify(selector) + ')]; const node = nodes.find((n) => (n.innerText || "").includes(' + JSON.stringify(text) + ')); if (!node || node.disabled) return false; node.click(); return true })()'); assert.ok(ok, 'clickText not found: ' + selector + ' :: ' + text) }
  const setInput = async (selector, value) => { const ok = await ui('(() => { const el = document.querySelector(' + JSON.stringify(selector) + '); if (!el) return false; const proto = el.tagName === "TEXTAREA" ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype; Object.getOwnPropertyDescriptor(proto, "value").set.call(el, ' + JSON.stringify(value) + '); el.dispatchEvent(new Event("input", { bubbles: true })); return true })()'); assert.ok(ok, 'setInput missing: ' + selector) }
  const text = async (selector) => (await ui('document.querySelector(' + JSON.stringify(selector) + ')?.innerText || ""')).trim()
  // Send real file paths through Chromium's drag store, including the protected hover phase.
  const dragFiles = async (selector, files, cancel = false) => {
    const point = await ui(`(() => {
      const rect = document.querySelector(${JSON.stringify(selector)}).getBoundingClientRect()
      return { x: rect.left + rect.width / 2, y: rect.top + rect.height / 2 }
    })()`)
    const debug = main.webContents.debugger
    debug.attach()
    try {
      const data = { items: [], files, dragOperationsMask: 1 }
      const send = type => debug.sendCommand('Input.dispatchDragEvent', { type, ...point, data })
      await send('dragEnter')
      await send('dragOver')
      if (cancel) await until('FBS hover', () => ui('!!document.querySelector("[data-drop-kind=rule]")'))
      await send(cancel ? 'dragCancel' : 'drop')
    } finally { debug.detach() }
    await until('drag overlay dismissed', () => ui('!document.querySelector(".folder-drop-overlay")'))
  }
  const state = () => ui('window.desktopApi.discovery.state()')
  const query = (q) => ui('window.desktopApi.discovery.query(' + JSON.stringify(q) + ')')
  const mutate = (a) => ui('window.desktopApi.discovery.mutate(' + JSON.stringify(a) + ')')
  const sourcePage = () => ui(`(() => {
    const keys = (selector, key) => [...document.querySelectorAll(selector)].map(node => node.dataset[key])
    const firstItem = document.querySelector('.db-row:not(.db-row-head), .db-card')
    return {
      actions: keys('.source-page-head [data-page-action]', 'pageAction'),
      tools: keys('.source-tools [data-page-tool]', 'pageTool'),
      columns: keys('.db-row-head [data-page-column]', 'pageColumn'),
      cells: Array.from(firstItem?.querySelectorAll('[data-page-column]') ?? [], node => node.dataset.pageColumn),
    }
  })()`)
  const reopenSource = async title => {
    await click('.db-nav[title="全部收藏"]')
    await until('source unmounted', () => ui('!document.querySelector(".source-page-head")'))
    await click(`.db-nav[title="${title}"]`)
  }
  const pageTab = async tab => {
    await click(`.dr-workbench-tabs [data-page-tab=${tab}]`)
    await until('page tab ' + tab, () => ui(`document.querySelector('.dr-workbench-tabs [data-page-tab=${tab}]')?.getAttribute('aria-selected') === 'true'`))
  }
  const openPageEditor = async (tab = 'filters') => {
    await click('.source-page-head [data-page-action=configure]')
    await click('.dr-workbench-side [data-kind=page] .dr-pick')
    await until('layout editor', () => ui('!!document.querySelector(".dr-workbench-tabs [data-page-tab=filters]")'))
    if (tab !== 'filters') await pageTab(tab)
  }
  const checkSearchScroll = async () => {
    await until('searchable options', () => ui('!!document.querySelector(".set-select-searchable .set-select-options")'))
    const stable = await ui(`(async () => {
      const popup = document.querySelector('.set-select-searchable')
      const input = popup.querySelector('.set-select-search')
      const list = popup.querySelector('.set-select-options')
      const top = input.getBoundingClientRect().top
      for (const offset of [143, list.scrollHeight, 120]) {
        list.scrollTop = offset
        await new Promise(resolve => requestAnimationFrame(resolve))
        const search = input.getBoundingClientRect()
        const frame = popup.getBoundingClientRect()
        if (!list.scrollTop || popup.scrollTop || Math.abs(search.top - top) > 1 || search.top - frame.top > 1) return false
        if (list.getBoundingClientRect().top < search.bottom || getComputedStyle(list).overflowY !== 'auto') return false
        if (document.elementFromPoint(frame.left + frame.width / 2, frame.top + 3) !== input) return false
      }
      return true
    })()`)
    assert.ok(stable, 'scrolling the options must never reveal a row above the search input')
  }

  await until('discovery nav', () => ui('!!document.querySelector(".fn-discovery")'))
  await shot('00-discovery-tab-unselected')
  const githubFile = path.join(__dirname, '..', 'sources', 'github.fbs')
  const upperCaseFile = path.join(tmp, 'GitHub.FBS')
  fs.copyFileSync(githubFile, upperCaseFile)
  await dragFiles('.app-shell', [upperCaseFile])
  await until('drop on dashboard opens preview', () => ui('!!document.querySelector(".dr-import-preview")'))
  assert.match(await text('.dr-import-preview'), /github\.com/)
  assert.deepEqual((await state()).rules.map(r => r.id), ['apple'])
  await click('.dr-import-cancel')
  await until('cancelled import', () => ui('!document.querySelector(".dr-import")'))
  await click('.db-nav[title="全部收藏"]')
  await until('discovery sidebar', () => ui('!!document.querySelector(".db-sidebar")'))
  let st = await state()
  assert.deepEqual(st.rules.map(r => r.id), ['apple'], 'a clean profile includes only App Store')
  const appleCountry = st.rules.find(r => r.id === 'apple').params?.find(p => p.name === 'country')
  assert.equal(appleCountry?.label, '国家/地区')
  assert.equal(appleCountry?.default, 'us')
  assert.equal(appleCountry?.options?.length, 175)
  assert.equal(appleCountry?.options?.filter(o => o.pinned).length, 6)
  assert.equal(appleCountry?.persist, true)
  assert.equal(st.items.length, 0)
  assert.equal(requests.length, 0, 'opening discovery must not trigger network')
  await shot('01-discovery-home')

  await click('.db-new-source')
  await until('new source dialog', () => ui('!!document.querySelector(".discovery-templates")'))
  const sourceIcons = await ui('JSON.stringify([...document.querySelectorAll(".discovery-templates .db-icon")].map((el) => { const r = el.getBoundingClientRect(); return [Math.round(r.width), Math.round(r.height)] }))')
  assert.deepEqual(JSON.parse(sourceIcons), st.rules.map(() => [18, 18]))
  await shot('01a-discovery-new-source')
  await click('.modal-close')
  await until('new source dialog closed', () => ui('!document.querySelector(".discovery-templates")'))

  const importFile = async (data, rejected = false, filename = 'books.json') => {
    await ui(`(() => {
      const input = document.querySelector('.dr-manager input[type=file]')
      const dt = new DataTransfer()
      const file = new File([${JSON.stringify(data)}], ${JSON.stringify(filename)}, { type: ${JSON.stringify(filename.endsWith('.fbs') ? 'application/octet-stream' : 'application/json')} })
      dt.items.add(file)
      input.files = dt.files
      input.dispatchEvent(new Event('change', { bubbles: true }))
    })()`)
    await until('source file processed', () => ui('!!document.querySelector(".dr-import-preview, .dr-import [role=alert]")'))
    assert.equal(await ui('!!document.querySelector(".dr-import-preview")'), !rejected, await text('.dr-import'))
  }
  await dragFiles('.discovery-root', [githubFile], true)
  const badFile = path.join(tmp, 'bad.fbs')
  fs.writeFileSync(badFile, '{')
  const playFile = path.join(__dirname, '..', 'sources', 'google-play.fbs')
  const batchCheck = () => ui('[...document.querySelectorAll(".dr-batch-entry input:checked")].map(n => n.closest(".dr-batch-entry").dataset.id)')
  await dragFiles('.discovery-root', [githubFile, badFile, upperCaseFile, playFile])
  await until('mixed drag preview', () => ui('document.querySelectorAll(".dr-batch-entry").length === 4'))
  assert.deepEqual(await batchCheck(), ['github', 'play'])
  assert.equal(await ui('document.querySelectorAll(".dr-batch-entry input:disabled").length'), 2)
  assert.match(await text('.dr-batch-list'), /JSON/)
  assert.match(await text('.dr-batch-list'), /重复项/)
  await click('.dr-batch-entry[data-id=play] .dr-icon')
  assert.match(await text('.dr-batch-detail'), /play\.google\.com/)
  await shot('01b-discovery-batch-review')
  await click('.dr-import-cancel')
  await until('cancel batch', () => ui('!document.querySelector(".dr-import")'))
  assert.deepEqual((await state()).rules.map(r => r.id), ['apple'])
  await dragFiles('.db-sidebar', [badFile])
  await until('malformed source', async () => (await text('.dr-import [role=alert]')).includes('JSON'))
  const oversized = path.join(tmp, 'large.fbs')
  fs.writeFileSync(oversized, Buffer.alloc(2 * 1024 * 1024 + 1))
  await dragFiles('.dr-import-file', [oversized])
  await until('oversized file rejected', async () => (await text('.dr-import [role=alert]')).includes('2 MB'))
  await dragFiles('.dr-import-file', [githubFile])
  await until('retry after invalid drops', () => ui('!!document.querySelector(".dr-import-preview")'))
  await click('.dr-import-cancel')
  await until('drop cancelled', () => ui('!document.querySelector(".dr-import")'))
  await until('FBS import available', () => ui('document.querySelector(".dr-manager input[type=file]")?.accept.includes(".fbs")'))
  for (const file of ['github.fbs', 'google-play.fbs', 'xiaohongshu.fbs', 'x.fbs']) {
    const data = fs.readFileSync(path.join(__dirname, '..', 'sources', file), 'utf8')
    const { rule } = JSON.parse(data)
    if (file === 'github.fbs') {
      await dragFiles('.dr-manager', [githubFile])
      await until('drop on rule manager', () => ui('!!document.querySelector(".dr-import-preview")'))
    } else await importFile(data, false, file)
    assert.ok(!(await state()).rules.some(r => r.id === rule.id), 'preview is not installation')
    await until('embedded icon in preview: ' + file, () => ui('document.querySelector(".dr-import-preview .db-icon img")?.naturalWidth > 0'))
    await click('.dr-import-confirm')
    await until('installed ' + file, () => ui(`!document.querySelector('.dr-import') && document.querySelector('.db-sidebar [data-source="${rule.id}"] img')?.naturalWidth > 0`))
  }
  assert.deepEqual((await state()).rules.map(r => r.id), ['apple', 'github', 'play', 'red', 'twitter'])
  await dragFiles('.dr-manager', [githubFile])
  await until('dropped duplicate requires confirmation', async () => (await text('.dr-import-confirm')).includes('确认覆盖'))
  await click('.dr-import-cancel')
  await until('cancel duplicate', () => ui('!document.querySelector(".dr-import")'))
  assert.ok(!(await state()).rollbackIds.includes('github'))
  const beforeBatch = (await state()).rules.filter(r => ['red', 'twitter'].includes(r.id))
  const batchFile = path.join(tmp, 'roundtrip.fbs')
  let batchSaved = false, batchFileName
  session.defaultSession.once('will-download', (_event, item) => {
    batchFileName = item.getFilename()
    item.setSavePath(batchFile)
    item.once('done', (_event, status) => { batchSaved = status === 'completed' })
  })
  await click('.dr-manager .dr-batch-export')
  await until('batch export list', () => ui('document.querySelectorAll(".dr-export .dr-batch-row").length === 5'))
  assert.ok(await ui('document.querySelector(".dr-export-confirm").disabled'))
  await click('.dr-export .dr-batch-all input')
  for (const id of ['apple', 'github', 'play']) await click(`.dr-export [data-id=${id}] input`)
  assert.ok(await ui('document.querySelector(".dr-export .dr-batch-all input").indeterminate'))
  await shot('01c-discovery-batch-export')
  await click('.dr-export-confirm')
  await until('batch FBS downloaded', () => batchSaved)
  assert.equal(batchFileName, 'fishbone-sources.fbs')
  const batchData = fs.readFileSync(batchFile, 'utf8')
  assert.deepEqual(JSON.parse(batchData), { format: 'fishbone-sources', schemaVersion: 1, rules: JSON.parse(JSON.stringify(beforeBatch)) })
  assert.doesNotMatch(batchData, /iconPreview|fishbone-media:/)
  for (const id of ['red', 'twitter']) await mutate({ type: 'removeRule', id })
  await until('removed batch sources', () => ui('document.querySelectorAll(".dr-rule-row").length === 3'))
  await dragFiles('.dr-manager', [batchFile, githubFile, badFile])
  await until('bundle and single file together', () => ui('document.querySelectorAll(".dr-batch-entry").length === 4'))
  assert.deepEqual(await batchCheck(), ['red', 'twitter'], 'existing sources must not be selected by default')
  await click('.dr-batch-all input')
  assert.deepEqual(await batchCheck(), ['red', 'twitter', 'github'])
  assert.match(await text('.dr-import-confirm'), /覆盖/)
  await clickText('.dr-batch-head button', '仅选新增')
  assert.deepEqual(await batchCheck(), ['red', 'twitter'])
  await click('.dr-import-confirm')
  await until('selected bundle saved', () => ui('!document.querySelector(".dr-import") && document.querySelectorAll(".dr-rule-row").length === 5'))
  assert.deepEqual((await state()).rules.filter(r => ['red', 'twitter'].includes(r.id)), beforeBatch)
  assert.ok(!(await state()).rollbackIds.includes('github'))
  const pickedFiles = [githubFile, playFile].map(file => [path.basename(file), fs.readFileSync(file, 'utf8')])
  assert.ok(await ui(`(() => {
    const input = document.querySelector('.dr-manager input[type=file]')
    const dt = new DataTransfer()
    for (const [name, data] of ${JSON.stringify(pickedFiles)}) dt.items.add(new File([data], name))
    input.files = dt.files
    input.dispatchEvent(new Event('change', { bubbles: true }))
    return input.multiple && !input.value
  })()`))
  await until('multi-select overwrite review', () => ui('document.querySelectorAll(".dr-batch-entry").length === 2'))
  assert.deepEqual(await batchCheck(), [])
  assert.ok(await ui('document.querySelector(".dr-import-confirm").disabled'))
  await click('.dr-batch-entry[data-id=play] input')
  await click('.dr-import-confirm')
  await until('explicit overwrite only', async () => (await state()).rollbackIds.includes('play'))
  assert.ok(!(await state()).rollbackIds.includes('github'))
  await mutate({ type: 'rollbackRule', id: 'play' })
  console.log('PASS FBS batch: mixed file drop, selection, cancel, real download, bundle reimport and explicit overwrite')
  assert.equal(requests.length, 0, 'importing FBS files with embedded icons makes no requests')
  console.log('PASS FBS drop: dashboard, sidebar, manager, cancellation, malformed, oversized, multiple and overwrite')
  console.log('PASS FBS: only App Store built in; four external files imported with embedded icons')

  const postId = '1987654321098765432'
  const postUid = `twitter:post:${postId}`
  await click('.db-nav[title="X"]')
  await click('.source-page-head [data-page-action=add]')
  await until('X link format', () => ui('!!document.querySelector(".dd-format [data-source=twitter]")'))
  await setInput('.dd-add .dd-input', `https://twitter.com/Dev_1/status/${postId}/photo/1?s=20`)
  await click('.dd-add button[type=submit]')
  await until('X link preview', () => ui('document.querySelector(".dd-choice")?.innerText.includes("@Dev_1")'))
  await click('.dd-choice .btn-primary')
  await until('X saved', () => ui('!!document.querySelector(".dd-choice .dd-tool")'))
  await setInput('.dd-add .dd-input', `https://x.com/i/status/${postId}`)
  await click('.dd-add button[type=submit]')
  await until('X duplicate recognized', () => ui('document.querySelector(".dd-choice .dd-tool")?.innerText.includes("已收藏")'))
  await click('.dd-add .modal-close')
  await until('X local list', () => ui('!!document.querySelector(".db-row .db-open")'))
  assert.deepEqual((await state()).items.map(x => [x.uid, x.url]), [[postUid, `https://x.com/Dev_1/status/${postId}`]])
  await setInput('.db-search input', 'missing-account')
  await until('X search filters locally', () => ui('!!document.querySelector(".db-empty")'))
  await setInput('.db-search input', '@dev_1')
  await click('.db-row .db-open')
  await until('X original link', () => ui(`document.querySelector('.dd-foot .dd-link')?.title === 'https://x.com/Dev_1/status/${postId}'`))
  assert.equal(requests.length, 0, 'X import, search and detail must stay offline')
  await click('.dd-head button[aria-label="关闭详情"]')
  await mutate({ type: 'remove', uid: postUid })
  console.log('PASS X：链接收藏、跨域去重、本地搜索和原帖入口')

  assert.equal(await ui('!!document.querySelector("[data-browser-views]")'), false)
  consent = true
  await click('.source-page-head .source-account-btn')
  await until('X login modal', () => ui('!!document.querySelector(".dd-account-dialog [data-account-login]")'))
  assert.equal(await ui('!!document.querySelector(".dd-account-dialog [data-account-field=credential]")'), false)
  await click('.dd-account-dialog [data-account-login]')
  await until('X signed in', () => ui('document.querySelector(".source-account-btn")?.innerText.includes("@Alice") && document.querySelectorAll("[data-browser-views] .source-categories button").length === 10'))
  assert.deepEqual(xPages.filter(([, p]) => p !== '/favicon.ico'), [['Alice', '/i/flow/login']])
  const xView = async (label, value) => {
    await clickText('[data-browser-views] .source-categories button', label)
    await until('X ' + label, async () => (await text('.db-row .db-open')).includes(value))
  }
  await xView('我的书签', 'Alice /i/bookmarks')
  assert.equal(await ui('document.querySelectorAll(".db-row .db-open").length'), 12)
  await click('.db-more')
  await until('X next page deduped', () => ui('document.querySelectorAll(".db-row .db-open").length === 13'))
  await click('[data-browser-views] .source-choice-menu')
  await until('X folders', async () => (await text('.dropdown-menu')).includes('稍后阅读'))
  assert.doesNotMatch(await text('.dropdown-menu'), /外站/)
  await clickText('.dropdown-menu .menu-item', '稍后阅读')
  await until('X folder posts', async () => (await text('.db-row .db-open')).includes('/i/bookmarks/42'))
  await click('.db-row .db-actions button[aria-label="加入收藏"]')
  await until('save X post', async () => (await state()).items.some(x => x.uid === 'twitter:post:100' && x.description.includes('/i/bookmarks/42')))
  await xView('我的点赞', 'Alice /Alice/likes')
  await xView('我的帖子', 'Alice /Alice 第')
  await xView('帖子与回复', 'Alice /Alice/with_replies')
  await xView('我的媒体', '媒体配图')
  await xView('提及我的', 'Alice /notifications/mentions')
  await xView('为你推荐', 'Alice /home')
  await xView('正在关注', '关注动态')
  await clickText('[data-browser-views] .source-categories button', '我的列表')
  await click('[data-browser-views] .source-choice-menu')
  await until('X lists', async () => (await text('.dropdown-menu')).includes('我的技术列表'))
  await clickText('.dropdown-menu .menu-item', '我的技术列表')
  await until('X list posts', async () => (await text('.db-row .db-open')).includes('/i/lists/55'))
  await click('.source-account-add')
  await click('.dd-account-dialog [data-account-login]')
  await until('X second account', async () => (await text('.source-account-btn')).includes('@Bob'))
  assert.equal(xSessions.length, 2)
  assert.equal((await text('.db-scroller')).includes('/i/lists/55'), false)
  await xView('我的点赞', 'Bob /Bob/likes')
  await clickText('[data-browser-views] .source-categories button', '本地收藏')
  await until('X local favorite survives switch', async () => (await text('.db-row .db-open')).includes('/i/bookmarks/42'))
  for (const account of (await ui('window.desktopApi.discovery.accounts()')).accounts.filter(a => a.channel === 'twitter')) {
    await ui(`window.desktopApi.discovery.removeAccount(${JSON.stringify(account.id)})`)
  }
  await until('X returns to offline mode', () => ui('!document.querySelector("[data-browser-views]")'))
  assert.equal(dialogCalls.length, 1, 'browser consent is scoped to one source')
  consent = false
  assert.equal((await state()).items[0].uid, 'twitter:post:100')
  await mutate({ type: 'remove', uid: 'twitter:post:100' })
  console.log('PASS X：独立浏览器登录、9 个账号分类、文件夹与列表、分页、切换账号和本地收藏')

  await click('.db-nav[title="GitHub"]')
  await until('github page 1 rows', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length === 2'), 15000)
  assert.ok(requests[0].includes('/search/repositories?q=stars%3A%3E10000'))
  assert.match(await text('.db-title'), /GitHub/)
  assert.match(await text('.db-row:not(.db-row-head)'), /octocat\/Hello-World/)
  await click('.db-more')
  await until('github page 2 rows', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length === 3'), 15000)
  assert.ok(requests.some((u) => u.includes('page=2')), 'second page requested via safe page cursor')
  await shot('02-discovery-github-list')
  await setInput('.db-search input', 'Hello-World')
  await click('.db-search button[type="submit"]')
  await until('github search one', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length === 1 && document.querySelector(".db-open")?.innerText.includes("octocat/Hello-World")'), 15000)
  assert.ok(requests.some((u) => u.includes('q=Hello-World')))
  await click('.db-row:not(.db-row-head) .db-actions button[aria-label="加入收藏"]')
  await until('github saved', async () => (await state()).items.some((x) => x.uid === 'github:repo:1296269'))
  await click('.db-open')
  await until('github drawer', () => ui('document.querySelector(".dd-drawer h2")?.innerText === "octocat/Hello-World"'))
  await until('overview values visible', () => ui('(() => { const d=[...document.querySelectorAll(".dd-fields dd")].find(n => n.innerText === "1296269"); if (!d) return false; const r=d.getBoundingClientRect(); return r.width>0 && r.right <= innerWidth && r.left >= 0 })()'))
  await shot('03-discovery-github-detail')
  await clickText('.dd-tabs button', 'README')
  await until('readme rendered', () => ui('!!document.querySelector(".dd-readme")'))
  assert.match(await text('.dd-readme'), /Hello World/)
  assert.ok(await ui('document.querySelectorAll(".dd-readme h1").length === 1'))
  assert.ok(await ui('document.querySelectorAll(".dd-readme .dd-md-list li").length === 1'))
  assert.ok(await ui('document.querySelectorAll(".dd-readme .dd-md-link").length >= 2'))
  assert.ok(await ui('document.querySelectorAll(".dd-readme .dd-md-pre").length === 1'))
  assert.equal(await ui('document.querySelector(".dd-readme").innerText.includes("<p>")'), false)
  assert.equal(await ui('document.querySelector(".dd-readme").innerText.includes("<a href")'), false)
  assert.doesNotMatch(await text('.dd-readme'), /supabase/)
  await shot('04-discovery-github-readme')
  await clickText('.dd-tabs button', 'Issues')
  await until('issues rows', () => ui('document.querySelectorAll(".dd-record").length === 3'), 15000)
  assert.match(await text('.dd-drawer'), /Fix docs/)
  assert.doesNotMatch(await text('.dd-drawer'), /PR should not show/)
  await clickText('.dd-tabs button', '版本发布')
  await until('releases rows', () => ui('document.querySelectorAll(".dd-record").length === 2'), 15000)
  assert.match(await text('.dd-drawer'), /v1\.0\.0/)
  await clickText('.dd-tabs button', '概览')
  await until('saved section', () => ui('!!document.querySelector(".dd-saved textarea")'))
  await setInput('.dd-saved textarea', '来自原生验证的备注')
  await setInput('.dd-saved input.dd-input', '开源,工具')
  await clickText('.dd-foot button', '保存修改')
  await until('note persisted', async () => (await state()).items.find((x) => x.uid === 'github:repo:1296269')?.note === '来自原生验证的备注')
  await click('.dd-head button[aria-label="关闭详情"]')
  await until('drawer closed', () => ui('!document.querySelector(".dd-drawer")'))

  // Create a group and verify its persisted assignment through the drawer.
  await click('.db-sidebar h3 .db-icon-btn[aria-label="新建分组"]')
  await until('group editor', () => ui('!!document.querySelector(".db-group-editor input")'))
  await setInput('.db-group-editor input', '竞品观察')
  await click('.db-group-editor button[type="submit"]')
  await until('group saved', async () => (await state()).groups.some((g) => g.name === '竞品观察'))
  const grp = (await state()).groups.find((g) => g.name === '竞品观察')
  await mutate({ type: 'edit', uid: 'github:repo:1296269', patch: { groupIds: [grp.id], subscribed: true, tags: ['开源', '工具'] } })
  await click('.db-nav[title="全部收藏"]')
  await until('library shows repo', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length === 1 && document.querySelector(".db-open")?.innerText.includes("octocat/Hello-World")'))
  await shot('05-discovery-library')

  main.reload()
  await until('reloaded discovery nav', () => ui('!!document.querySelector(".fn-discovery")'), 20000)
  await click('.fn-discovery')
  await until('library after reload', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length === 1 && document.querySelector(".db-open")?.innerText.includes("octocat/Hello-World")'), 15000)
  st = await state()
  assert.equal(st.items[0].note, '来自原生验证的备注')
  assert.ok(st.items[0].groupIds.includes(grp.id) && st.items[0].subscribed === true)
  assert.ok(st.events.length >= 0)
  console.log('PASS 发现浏览：GitHub 在线列表 / Link 分页 / 搜索 / 收藏 / 详情 / 规则数据 / 备注 / 分组 / 重载持久化')

  // Account config lives in the add-link dialog; account modules live in the account menu.
  await click('.db-nav[title="GitHub"]')
  await until('public github charts before login', () => ui('[...document.querySelectorAll(".sa-chart-tab")].some(n => n.innerText.includes("热门仓库"))'))
  assert.equal(await ui('!!document.querySelector(".source-views")'), false, 'the redundant online-browse view tab is removed')
  assert.match(await text('.source-account-btn'), /添加账号/, 'rules with account auth show the add-account entry before login')
  await until('github rows before login', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length >= 1'), 15000)
  await click('.source-page-head [data-page-action=add]')
  await until('add dialog account config', () => ui('!!document.querySelector(".dd-add .dd-add-account-config")'))
  assert.match(await text('.dd-add-account-config'), /账号配置/)
  await shot('04aa-discovery-github-add-account-config')
  await click('.dd-add-account-config .source-account-btn')
  await until('account modal from add dialog', () => ui('!!document.querySelector(".dd-account-modal")'))
  assert.match(await text('.dd-account-intro'), /当前账号会用于需要登录的模块/, 'account hint describes the optional account scope')
  assert.doesNotMatch(await text('.dd-account-intro'), /我的 Star|我的项目/, 'account hint is not GitHub-specific')
  await setInput('.dd-account-form [data-account-field=name]', '测试账号 A')
  await setInput('.dd-account-form [data-account-field=credential]', 'native-token-A')
  await click('.dd-account-form button[type=submit]')
  await until('account A in add dialog', () => ui('document.querySelector(".dd-add-account-config .source-account-btn")?.innerText.includes("测试账号 A")'))
  await ui('document.querySelector(".modal:not(.dd-add) .modal-close")?.click()')
  await until('account modal closed after save', () => ui('!document.querySelector(".dd-account-modal")'))
  await click('.dd-add .modal-close')
  await until('add dialog closed after account config', () => ui('!document.querySelector(".dd-add")'))
  await until('account A active in header after config', () => ui('document.querySelector(".source-account-btn")?.innerText.includes("测试账号 A")'))
  await until('github rows with account A', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length >= 1'), 15000)
  assert.equal(requestHeaders.filter(entry => entry.headers.Authorization).length, 0, 'adding an account does not attach credentials to public requests')
  assert.ok(!requestHeaders.some(entry => entry.headers.Authorization === 'Bearer native-token-B'))
  assert.equal(await ui('[...document.querySelectorAll(".sa-chart-tab")].some(n => /我的 Star|我的项目/.test(n.innerText))'), false, 'account modules are not top-level chart tabs')
  await click('.source-account-btn')
  await until('account dropdown with modules', () => ui('!!document.querySelector(".dropdown-menu") && [...document.querySelectorAll(".dropdown-menu .menu-item")].some(n => n.innerText.includes("我的 Star"))'))
  assert.match(await text('.dropdown-menu'), /账号模块[\s\S]*我的 Star[\s\S]*我的项目/)
  assert.doesNotMatch(await text('.dropdown-menu'), /公开浏览|不使用账号/, 'no public browsing option in the account menu')
  assert.doesNotMatch(await text('.dropdown-menu'), /管理账号/, 'manage accounts entry is removed from the account menu')
  await shot('04c-discovery-github-account-menu')
  await clickText('.dropdown-menu .menu-item', '我的 Star')
  await until('my starred repositories', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length === 1 && document.querySelector(".db-row .db-open")?.innerText.includes("octocat/Hello-World")'), 15000)
  assert.ok(requestHeaders.some(entry => entry.url.includes('/user/starred') && entry.headers.Authorization === 'Bearer native-token-A'), 'my stars request uses active account token')
  await click('.source-account-btn')
  await until('account dropdown for own repos', () => ui('[...document.querySelectorAll(".dropdown-menu .menu-item")].some(n => n.innerText.includes("我的项目"))'))
  await clickText('.dropdown-menu .menu-item', '我的项目')
  await until('my own repositories', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length === 2'), 15000)
  assert.ok(requestHeaders.some(entry => entry.url.includes('/user/repos') && entry.headers.Authorization === 'Bearer native-token-A'), 'my projects request uses active account token')
  await click('.source-account-add')
  await until('account modal reopened', () => ui('!!document.querySelector(".dd-account-modal")'))
  await shot('04a-discovery-github-account-modal')
  await until('new account form', () => ui('!!document.querySelector(".dd-account-form [data-account-field=name]")'))
  await setInput('.dd-account-form [data-account-field=name]', '测试账号 B')
  await setInput('.dd-account-form [data-account-field=credential]', 'native-token-B')
  await click('.dd-account-form button[type=submit]')
  await until('two accounts stored', () => ui('document.querySelectorAll(".dd-account-row").length === 2'))
  const switchStart = requestHeaders.length
  await clickText('.dd-account-pick', '测试账号 B')
  await until('account modal closed after switch', () => ui('!document.querySelector(".dd-account-modal")'))
  await until('account B active', () => ui('document.querySelector(".source-account-btn")?.innerText.includes("测试账号 B")'))
  assert.equal(await ui('!!document.querySelector(".source-views")'), false, 'single-view source has no view tab strip')
  await until('account B request sent', () => requestHeaders.slice(switchStart).some(entry => entry.headers.Authorization === 'Bearer native-token-B'), 15000)
  await until('github rows with account B', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length >= 1'), 15000)
  assert.ok(requestHeaders.slice(switchStart).some(entry => entry.headers.Authorization === 'Bearer native-token-B'), 'switching accounts changes the request credential')
  assert.ok(!requestHeaders.slice(switchStart).some(entry => entry.headers.Authorization === 'Bearer native-token-A'))
  assert.ok(!requestHeaders.some(entry => entry.headers.Authorization && !entry.url.includes('/user/')), 'public requests remain anonymous after login')
  await until('both account chips visible', () => ui('[...document.querySelectorAll(".source-account-chip")].filter(n => /测试账号 [AB]/.test(n.innerText)).length === 2'))
  assert.ok(await ui('(() => { const a=document.querySelector(".source-account-slot"); const add=document.querySelector(".source-page-head [data-page-action=add]"); return !!a && !!add && !!(a.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING) })()'), 'account list sits at the top-right before the add action')
  await shot('04b-discovery-github-account-list')
  const chipSwitch = requestHeaders.length
  await clickText('.source-account-chip', '测试账号 A')
  await until('account chip switches active account', () => ui('document.querySelector(".source-account-btn")?.innerText.includes("测试账号 A")'))
  await until('chip switch request sent', () => requestHeaders.slice(chipSwitch).some(entry => entry.url.includes('/user/repos') && entry.headers.Authorization === 'Bearer native-token-A'), 15000)
  await click('.source-account-add')
  await until('account modal for removal', () => ui('!!document.querySelector(".dd-account-modal")'))
  await click('.dd-account-row:nth-child(2) button[aria-label="移除账号"]')
  await until('remove account confirm', () => ui('!!document.querySelector(".btn-danger")'))
  await click('.btn-danger')
  await until('account A active after removing B', () => ui('document.querySelector(".source-account-btn")?.innerText.includes("测试账号 A")'))
  await until('one account row after removing B', () => ui('document.querySelectorAll(".dd-account-row").length === 1'))
  await click('.dd-account-row button[aria-label="移除账号"]')
  await until('remove last account confirm', () => ui('!!document.querySelector(".btn-danger")'))
  await click('.btn-danger')
  await until('no account rows after last removal', () => ui('document.querySelectorAll(".dd-account-row").length === 0'))
  await click('.modal .modal-close')
  await until('account modal closed after last removal', () => ui('!document.querySelector(".dd-account-modal")'))
  await until('add account button restored after logout', () => ui('document.querySelector(".source-account-btn")?.innerText.includes("添加账号")'))
  await until('public chart restored after logout', () => ui('[...document.querySelectorAll(".sa-chart-tab")].some(n => n.innerText.includes("热门仓库")) && !document.querySelector(".dropdown-menu")'), 15000)
  const accountsAfter = await ui('window.desktopApi.discovery.accounts()')
  assert.equal(accountsAfter.accounts.length, 0)
  assert.equal(accountsAfter.active.github, null)
  console.log('PASS 多账号：添加弹窗账号配置 / 下拉账号与账号模块 / 切换凭据 / 移除与回退')


  await click('.db-nav-foot button')
  await until('rules manager', () => ui('!!document.querySelector(".dr-manager")'))
  const books = { ...require('../docs/discovery-rules/books.json'), icon: bookIcon }
  const bookRule = async () => (await state()).rules.find(rule => rule.id === books.id)
  await importFile(JSON.stringify({ ...books, id: 'github' }), true)
  assert.match(await text('.dr-import [role=alert]'), /来源标识的执行方式不可替换/)
  await click('.dr-import-cancel')
  await importFile(JSON.stringify({ ...books, domain: 'github.com' }))
  assert.equal(await ui('document.querySelector(".dr-import-confirm").disabled'), true, 'cannot add an existing domain under another ID')
  await click('.dr-import-cancel')
  await importFile('\uFEFF' + JSON.stringify(books))
  assert.match(await text('.dr-import-preview'), /books\.toscrape\.com/)
  assert.match(await text('.dr-import-preview'), /images\.example\.org/)
  assert.equal(bookIconRequests, 0, 'an unconfirmed rule never downloads images')
  assert.equal(await bookRule(), undefined, 'preview does not install a rule')
  await click('.dr-import-confirm')
  await until('import adds a source', () => ui('!!document.querySelector(".db-nav[title=\\"Books to Scrape\\"]")'))
  assert.equal((await bookRule()).browser.item, 'article.product_pod')
  await until('installed remote icon', () => ui('document.querySelector(".db-sidebar [data-source=books-catalogue] img")?.naturalWidth === 1'))
  assert.equal(bookIconRequests, 1, 'header and sidebar share one download')
  testingBooks = true
  await click('.db-nav[title="Books to Scrape"]')
  await until('public browser views', () => ui('document.querySelectorAll("[data-browser-views] .source-categories button").length === 3'))
  assert.equal(bookVisits.length, 0, 'neither import nor opening the local view navigates')
  consent = true
  await xView('全部图书', 'Native test book')
  assert.equal(await ui('document.querySelectorAll(".db-row .db-open").length'), 1, 'foreign links must be dropped')
  await click('.db-row .db-actions button[aria-label="加入收藏"]')
  const bookUid = 'books-catalogue:article:test_45'
  await until('saved custom browser snapshot', async () => (await state()).items.some(x => x.uid === bookUid && x.snapshot && x.description === '£12'))
  await xView('旅行', 'Travel guide')
  testingBooks = false
  consent = false
  await click('.db-nav-foot button')
  const downloaded = path.join(tmp, 'books-export.fbs')
  let complete = false
  let filename
  session.defaultSession.once('will-download', (_evt, item) => {
    filename = item.getFilename()
    item.setSavePath(downloaded)
    item.once('done', (_event, status) => { complete = status === 'completed' })
  })
  await click('.dr-rule-row:has([data-source="books-catalogue"]) .task-more')
  await until('export menu', async () => (await text('.dropdown-menu')).includes('导出 FBS'))
  await clickText('.dropdown-menu .menu-item', '导出 FBS')
  await until('export completed', () => complete)
  assert.equal(filename, `${books.id}.fbs`)
  const exported = fs.readFileSync(downloaded, 'utf8')
  const { iconPreview, ...portableBooks } = await bookRule()
  assert.match(iconPreview, /^fishbone-media:\/\/discovery-icon\/[a-f0-9]{64}$/)
  assert.equal(portableBooks.icon, bookIcon)
  assert.deepEqual(JSON.parse(exported), { format: 'fishbone-source', schemaVersion: 1, rule: JSON.parse(JSON.stringify(portableBooks)) })
  assert.doesNotMatch(exported, /Native test book|Travel guide|test_45|iconPreview|fishbone-media:/)
  await mutate({ type: 'removeRule', id: books.id })
  await until('source removed', () => ui('!document.querySelector(".dr-rule-row [data-source=books-catalogue]")'))
  await clickText('.dr-manager .dr-bar button', '导入')
  await until('paste source', () => ui('!!document.querySelector(".dr-import-paste")'))
  await setInput('.dr-import-paste', exported)
  await click('.dr-import-review')
  await click('.dr-import-confirm')
  await until('export reimported', bookRule)
  assert.deepEqual(JSON.parse(JSON.stringify(await bookRule())), { ...JSON.parse(exported).rule, iconPreview })
  assert.equal(bookIconRequests, 1, 'reinstall reuses the cached icon')
  assert.ok((await state()).items.some(x => x.uid === bookUid))
  await importFile(exported, false, filename)
  assert.match(await text('.dr-import-confirm'), /确认覆盖/)
  await click('.dr-import-cancel')
  await mutate({ type: 'remove', uid: bookUid })
  await mutate({ type: 'removeRule', id: books.id })
  console.log('PASS 导入新网页源、授权浏览、收藏快照、导出文件与粘贴重建')

  await clickText('.dr-source', 'GitHub')
  await until('rule editor', () => ui('!!document.querySelector(".dr-editor")'))
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-nav").length'), 0, 'top navigation row should be removed')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-nav .task-tabs").length'), 0, 'top-level tab strip should be removed')
  assert.equal(await ui('document.querySelector(".dr-editor .dr-workbench-side .dr-side-group")?.getAttribute("data-group")'), 'base', 'base info should be the first sidebar group')
  assert.equal(await ui('document.querySelector(".dr-editor .dr-workbench-side .dr-option.selected[data-kind=base] .dr-pick")?.innerText.trim()'), '基础信息')
  assert.deepEqual(await ui('[...document.querySelectorAll(".dr-editor .dr-workbench-side .dr-side-head strong")].map(n => n.innerText.replace(/[0-9\\s]+/g, ""))'), ['基础', '列表规则', '发现规则', '详情规则'])
  assert.equal(await ui('document.querySelectorAll(".dr-workbench-side .dr-side-add").length'), 2, 'chart and tab add buttons should use the compact plus style')
  assert.deepEqual(await ui('[...document.querySelectorAll(".dr-workbench-side .dr-side-add")].map(n => n.getAttribute("aria-label"))'), ['新增发现项', '新增页签'])
  const addStyle = JSON.parse(await ui('(() => { const n=document.querySelector(".dr-workbench-side .dr-side-add"); const c=getComputedStyle(n); const r=n.getBoundingClientRect(); return JSON.stringify({ w: Math.round(r.width), h: Math.round(r.height), radius: c.borderRadius, bg: c.backgroundColor, text: n.innerText.trim(), plus: !!n.querySelector("svg") }) })()'))
  assert.ok(addStyle.w === 26 && addStyle.h === 26 && addStyle.radius === '8px' && addStyle.text === '' && addStyle.plus, 'sidebar add buttons should be icon-only 26px rounded plus buttons')
  assert.notEqual(addStyle.bg, 'rgba(0, 0, 0, 0)', 'sidebar add buttons should have a light gray background')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-editor .dr-workbench")).gridTemplateColumns.split(" ")[0]'), '220px', 'sidebar column should be narrower')
  assert.ok(await ui('document.querySelector(".dr-editor .dr-workbench-side").getBoundingClientRect().width <= 205'), 'sidebar card should be narrower')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-editor .dr-workbench-side")).paddingLeft'), '10px', 'sidebar should have tighter horizontal padding')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-editor .dr-workbench-side")).marginLeft'), '12px', 'sidebar should have tighter left spacing')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-editor .dr-workbench-side")).marginRight'), '8px', 'sidebar should have tighter right spacing')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-editor .dr-workbench-side .dr-option .dr-pick")).fontSize'), '13px')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-editor .dr-workbench-side .dr-side-head strong")).fontWeight'), '400')
  if ((await ui('document.documentElement.dataset.theme || "light"')) !== 'dark') assert.equal(await ui('getComputedStyle(document.querySelector(".dr-editor .dr-workbench-side")).backgroundColor'), 'rgb(253, 253, 253)', 'light sidebar background should match the sampled #fdfdfd')
  assert.ok(await ui('(() => { const c=getComputedStyle(document.querySelector(".dr-editor .dr-workbench-side")); return parseFloat(c.marginLeft) > 0 && parseFloat(c.marginBottom) > 0 && parseFloat(c.borderRadius) >= 10 })()'), 'sidebar should be an inset rounded card away from left and bottom edges')
  assert.ok(await ui('document.querySelectorAll(".dr-editor .dr-base-pane .form-row .field").length >= 4'), 'base info should use the add-project form-row/field layout')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-editor .dr-base-pane .form-row .field input")).borderRadius'), '8px')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-editor .dr-base-pane .form-row .field input")).padding'), '8px 12px')
  const authRequiredCheck = await ui('(() => { const input = document.querySelector(".dr-auth-editor .dr-check input[type=checkbox]"); const span = input?.parentElement?.querySelector("span"); if (!input || !span) return null; const s = getComputedStyle(input); const a = input.getBoundingClientRect(), b = span.getBoundingClientRect(); return { width: s.width, height: s.height, appearance: s.appearance, sameRow: Math.abs((a.top + a.height / 2) - (b.top + b.height / 2)) < 6, dy: Math.round((a.top + a.height / 2) - (b.top + b.height / 2)) } })()')
  assert.ok(authRequiredCheck, 'account access section exposes the required-login checkbox')
  assert.equal(authRequiredCheck.width, '16px', 'required-login checkbox uses project checkbox width')
  assert.equal(authRequiredCheck.height, '16px', 'required-login checkbox uses project checkbox height')
  assert.equal(authRequiredCheck.appearance, 'none', 'required-login checkbox uses project checkbox style')
  assert.equal(authRequiredCheck.sameRow, true, 'required-login label sits beside its checkbox: ' + JSON.stringify(authRequiredCheck))
  assert.match(await ui('document.querySelector(".dr-auth-required-hint")?.innerText || ""'), /整个来源不会发起查询/, 'required-login checkbox explains its scope')
  assert.deepEqual(await ui('[...document.querySelectorAll(".dr-workbench-side [data-group=base] .dr-option")].map(n => n.getAttribute("data-kind"))'), ['base', 'json'], 'JSON should sit directly below base info in the sidebar')
  assert.equal(await ui('document.querySelectorAll(".dr-workbench-side .dr-switch").length'), 0, 'sidebar should not have enable switches')
  assert.equal(await ui('!!document.querySelector(".dr-workbench-topline")'), false, 'base info should not show the rule tabs topline')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-btn.test").length'), 0, 'run test button should only appear in rule info')
  await click('.dr-workbench-side [data-chart="我的 Star"] .dr-pick')
  await until('account chart settings', () => ui('!!document.querySelector(".dr-editor .dr-chart-account input[data-chart-requires-account]")'))
  assert.equal(await ui('document.querySelector(".dr-editor .dr-chart-account input").checked'), true, '我的 Star requires account')
  assert.match(await text('.dr-editor .dr-chart-account'), /需要登录账号/)
  await click('.dr-workbench-side [data-kind=base] .dr-pick')
  await until('back to base after account chart check', () => ui('!!document.querySelector(".dr-editor .dr-base-pane")'))
  await ui('document.querySelector(".dr-workbench-side [data-kind=json] .dr-pick")?.click()')
  await until('json editor opened', () => ui('!!document.querySelector(".dr-editor .dr-json-editor .dr-json-input")'))
  assert.ok(await ui('!!document.querySelector(".dr-workbench-side [data-kind=json].selected")'), 'JSON sidebar item should be active while editing JSON')
  assert.ok(await ui('!!document.querySelector(".dr-editor .dr-json-editor .dr-json-highlight .dr-jk-key") && !!document.querySelector(".dr-editor .dr-json-editor .dr-jk-string")'), 'JSON editor should provide syntax highlighting')
  assert.ok(await ui('document.querySelectorAll(".dr-editor .dr-json-gutter > div").length > 10'), 'JSON editor should show line numbers')
  assert.equal(await ui('!!document.querySelector(".dr-editor .dr-json-body .dr-split")'), false, 'JSON mode should not render the old object-validation split')
  assert.ok(await ui('![...document.querySelectorAll(".dr-editor button")].some(n => (n.innerText || "").includes("放弃 JSON 修改"))'), 'JSON discard button should be removed')
  assert.equal(await ui('document.querySelector(".dr-editor .dr-json-body .dr-base-head strong")?.innerText.trim()'), 'JSON', 'JSON module should have a heading')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-json-body .dr-base-head p").length'), 0, 'JSON heading should have no subtitle')
  const jsonAlign = JSON.parse(await ui('(() => { const e=document.querySelector(".dr-json-editor").getBoundingClientRect(); const s=document.querySelector(".dr-workbench-side").getBoundingClientRect(); const h=document.querySelector(".dr-json-body .dr-base-head").getBoundingClientRect(); return JSON.stringify({ headerTopDiff: Math.round(Math.abs(h.top-s.top)), editorTopGap: Math.round(e.top-h.top), bottomDiff: Math.round(Math.abs(e.bottom-s.bottom)), h: Math.round(e.height) }) })()'))
  assert.ok(jsonAlign.headerTopDiff <= 1, 'JSON heading should align with the sidebar top')
  assert.ok(jsonAlign.editorTopGap > 20, 'JSON editor should sit below its heading')
  assert.ok(jsonAlign.bottomDiff <= 1, 'JSON editor frame should align bottom with sidebar')
  assert.ok(jsonAlign.h > 350, 'JSON editor should fill the remaining height')
  await shot('55-discovery-json-sidebar-open')
  await clickText('.dr-workbench-side [data-request="base"] .dr-pick', '基础请求')
  await until('json menu switch to request', () => ui('!document.querySelector(".dr-editor .dr-json-editor") && !!document.querySelector(".dr-editor .dr-requests")'))
  await clickText('.dr-workbench-side [data-kind="base"] .dr-pick', '基础信息')
  await until('base form after json menu switch', () => ui('!!document.querySelector(".dr-editor .dr-base-pane")'))
  await ui('document.querySelector(".dr-workbench-side [data-kind=json] .dr-pick")?.click()')
  await until('json editor reopened', () => ui('!!document.querySelector(".dr-editor .dr-json-editor .dr-json-input")'))
  const jsonBeforeInvalid = await ui('document.querySelector(".dr-editor .dr-json-input").value')
  await setInput('.dr-editor .dr-json-input', '{')
  await clickText('.dr-workbench-side [data-request="base"] .dr-pick', '基础请求')
  await wait(150)
  assert.ok(await ui('!!document.querySelector(".dr-editor .dr-json-input") && !!document.querySelector(".dr-editor [role=status].dr-error")'), 'invalid JSON should keep JSON mode and show an error')
  await setInput('.dr-editor .dr-json-input', jsonBeforeInvalid)
  await clickText('.dr-workbench-side [data-kind="base"] .dr-pick', '基础信息')
  await until('base form after invalid json', () => ui('!!document.querySelector(".dr-editor .dr-base-pane")'))
  await ui('document.querySelector(".dr-workbench-side [data-kind=json] .dr-pick")?.click()')
  await until('json editor opened again', () => ui('!!document.querySelector(".dr-editor .dr-json-editor .dr-json-input")'))
  await ui('document.querySelector(".dr-workbench-side [data-kind=json] .dr-pick")?.click()')
  await until('json editor closed', () => ui('!document.querySelector(".dr-editor .dr-json-editor")'))
  await until('base form after json', () => ui('!!document.querySelector(".dr-editor .dr-base-pane")'))
  assert.equal(await ui('document.querySelector(".dr-editor .dr-base-head strong")?.innerText.trim()'), '基础信息', 'base heading should be 基础信息')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-base-head p").length'), 0, 'base info subtitle should be removed')
  await shot('06-discovery-rule-editor')
  assert.equal(await ui('document.querySelectorAll(".dr-editor select").length'), 0, 'rule editor must use the shared Select for all dropdowns')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-base-pane .set-select").length'), 0, 'base type and interval should not use Select dropdowns')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-base-pane .dr-base-tabs").length'), 2, 'base type and interval should use tab groups')
  assert.deepEqual(await ui('[...document.querySelectorAll(".dr-editor .dr-base-pane .dr-base-tabs")[0].querySelectorAll("button")].map(n => n.innerText.trim())'), ['应用', '仓库', '笔记', '帖子', '文章'])
  assert.deepEqual(await ui('[...document.querySelectorAll(".dr-editor .dr-base-pane .dr-base-tabs")[1].querySelectorAll("button")].map(n => n.innerText.trim())'), ['手动', '每小时', '每天', '每周'])
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-base-pane .dr-base-tabs button.active").length'), 2, 'one active tab in each group')
  await clickText('.dr-editor .dr-base-pane .dr-base-tabs button', '仓库')
  await until('base type tab selected', () => ui('document.querySelector(".dr-editor .dr-base-pane .dr-base-tabs button.active")?.innerText.trim() === "仓库"'))
  assert.ok(await ui('!!document.querySelector(".dr-editor .icon-drop")'), 'base tab should include the source icon uploader')
  await setInput('[data-rule-icon-input]', 'http://localhost/icon.png')
  await until('block unsafe icon', () => ui('document.querySelector("[data-rule-icon-input]").getAttribute("aria-invalid") === "true" && document.querySelector(".dr-editor .modal-actions .dr-btn.primary").disabled'))
  await setInput('[data-rule-icon-input]', 'https://avatars.githubusercontent.com/preview.png')
  await until('do not fetch a URL while editing', () => ui('document.querySelector("[data-rule-icon-input]").getAttribute("aria-invalid") === "false" && !document.querySelector("[data-rule-icon-preview] img")'))
  await setInput('[data-rule-icon-input]', ruleIconPng)
  await until('raw base64 preview', () => ui('document.querySelector("[data-rule-icon-preview] img")?.naturalWidth === 1'))
  await click('[data-rule-icon-remove]')
  openDialogResult = { canceled: false, filePaths: [ruleIconPath] }
  await click('.dr-editor .icon-drop')
  await until('source icon picked', () => ui('!!document.querySelector(".dr-editor .icon-drop img")'))
  assert.match(await ui('document.querySelector(".dr-editor .icon-drop img")?.getAttribute("src") || ""'), /^data:image\/png;base64,/)
  assert.ok(await ui('!!document.querySelector(".dr-editor .dr-title .db-icon img")'), 'title icon should use the uploaded source icon')
  openDialogResult = null
  await click('.dr-editor .icon-drop-hint .btn-soft')
  await until('source icon removed', () => ui('!document.querySelector(".dr-editor .icon-drop img")'))
  await ui('(() => { const bytes=Uint8Array.from(atob("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII="), c => c.charCodeAt(0)); const file=new File([bytes], "rule-icon.png", { type: "image/png" }); const dt=new DataTransfer(); dt.items.add(file); const el=document.querySelector(".dr-editor .icon-drop"); el.dispatchEvent(new DragEvent("dragover", { bubbles: true, cancelable: true, dataTransfer: dt })); el.dispatchEvent(new DragEvent("drop", { bubbles: true, cancelable: true, dataTransfer: dt })); })()')
  await until('source icon dropped', () => ui('!!document.querySelector(".dr-editor .icon-drop img")'))
  assert.match(await ui('document.querySelector(".dr-editor .icon-drop img")?.getAttribute("src") || ""'), /^data:image\/png;base64,/)
  await shot('30-discovery-source-icon-upload')
  assert.equal(await ui('!!document.querySelector(".dr-editor .dr-requests")'), false, 'base tab should only contain source basics')
  assert.equal(await ui('!!document.querySelector(".dr-editor .dr-inline-field-parser")'), false, 'field parser should live under list rules')
  await clickText('.dr-workbench-side [data-request="base"] .dr-pick', '基础请求')
  await until('rule config workbench', () => ui('!!document.querySelector(".dr-editor .dr-workbench") && !!document.querySelector(".dr-workbench-tabs")'))
  assert.deepEqual(await ui('[...document.querySelectorAll(".dr-workbench-tabs .task-tabs button")].map(n => n.innerText.trim())'), ['规则信息', '对象验证', '测试结果'])
  assert.ok(await ui('!!document.querySelector(".dr-workbench-topline .dr-top-test")'), 'run test button should sit in the top-right topline on rule info')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .modal-actions .dr-btn.test").length'), 0, 'run test button should not remain in the footer')
  const workTabs = await ui('(() => { const w=document.querySelector(".dr-workbench-tabs"); const b=w.querySelector(".task-tabs button"); const p=document.querySelector(".dr-workbench-pane"); return {border:getComputedStyle(w).borderBottomWidth, h:b.getBoundingClientRect().height, f:parseFloat(getComputedStyle(b).fontSize), pt:parseFloat(getComputedStyle(p).paddingTop)} })()')
  assert.equal(workTabs.border, '0px', 'rule info tabs should not have a bottom divider')
  assert.ok(workTabs.h <= 26 && workTabs.f <= 12, 'rule info tabs should stay compact')
  assert.ok(workTabs.pt >= 26, 'rule info tabs should leave more space above the content')
  assert.equal(await ui('document.querySelectorAll(".dr-workbench-side .dr-side-group").length'), 4)
  assert.ok(await ui('!!document.querySelector(".dr-workbench .dr-requests") && !!document.querySelector(".dr-workbench .dr-inline-field-parser")'))
  assert.equal(await ui('document.querySelectorAll(".dr-workbench-side [data-kind=categories]").length'), 0, 'categories should not remain in the sidebar')
  assert.equal(await ui('document.querySelectorAll(".dr-workbench-side .dr-pick svg").length'), 0, 'sidebar menu items should not have leading icons')
  const ghCategories = (await state()).rules.find(r => r.id === 'github').categories
  assert.ok(ghCategories.length === 12 && ghCategories.every(c => c.chart), 'stored github categories should be owned by a chart')
  assert.deepEqual([...new Set(ghCategories.map(c => c.chart))], ['热门仓库', '最近更新'])
  await clickText('.dr-workbench-side [data-request="base"] .dr-pick', '基础请求')
  await until('back to list request info', () => ui('!!document.querySelector(".dr-workbench .dr-requests") && !!document.querySelector(".dr-workbench .dr-inline-field-parser")'))
  await shot('33-discovery-rule-workbench')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-workbench-body")).overflowX'), 'hidden', 'workbench body must not drift horizontally')
  await ui('(() => { const b=document.querySelector(".dr-workbench-body"); b.scrollTop = b.scrollHeight; b.dispatchEvent(new Event("scroll")); })()')
  await until('workbench scrolled to bottom', () => ui('document.querySelector(".dr-workbench-body").scrollTop > 100'))
  assert.equal(await ui('document.querySelector(".dr-workbench-body").scrollLeft'), 0, 'horizontal scroll must stay reset after scrolling down')
  await ui('document.querySelector(".dr-workbench-body").scrollTop = 0')
  const themeBefore = await ui('document.documentElement.dataset.theme || ""')
  await ui('document.documentElement.dataset.theme = "dark"')
  await wait(120)
  const darkTabs = await ui('(() => { const bg=s => getComputedStyle(document.querySelector(s)).backgroundColor; return { modal: bg(".dr-editor.modal"), tabs: bg(".dr-workbench-tabs .task-tabs"), active: bg(".dr-workbench-tabs .task-tabs button.active") } })()')
  assert.notEqual(darkTabs.tabs, darkTabs.modal, 'dark tab well must contrast with the modal surface')
  assert.notEqual(darkTabs.active, darkTabs.tabs, 'dark active tab must contrast with the tab well')
  await ui('document.documentElement.dataset.theme = ' + JSON.stringify(themeBefore))
  await wait(80)
  await clickText('.dr-workbench-side [data-group="charts"] [data-kind="chart"] .dr-pick', '热门仓库')
  await until('chart info selected', () => ui('!!document.querySelector(".dr-workbench-side .dr-option.selected[data-kind=chart]") && !!document.querySelector(".dr-workbench-pane .dr-inline-field-parser")'))
  assert.ok(await ui('!!document.querySelector(".dr-workbench .dse-request-inline .dse-target input")'), 'chart request config should be embedded inline')
  assert.ok(await ui('!!document.querySelector(".dr-rule-split .dr-rule-rail .dr-rail-main.selected")'), 'chart entry should default to its main rule')
  const railPlacement = JSON.parse(await ui('(() => { const c=document.querySelector(".dr-rule-content").getBoundingClientRect(); const r=document.querySelector(".dr-rule-rail").getBoundingClientRect(); const b=document.querySelector(".dr-workbench-body").getBoundingClientRect(); return JSON.stringify({ contentRight: Math.round(c.right), railLeft: Math.round(r.left), gap: Math.round(b.right - r.right) }) })()'))
  assert.ok(railPlacement.railLeft >= railPlacement.contentRight, 'rule rail should sit to the right of the content')
  assert.ok(railPlacement.gap >= 0 && railPlacement.gap <= 24, 'rule rail should sit at the far right edge of the workbench body')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-rule-rail")).borderRadius'), '14px', 'rule rail should be a rounded card')
  assert.ok(await ui('parseFloat(getComputedStyle(document.querySelector(".dr-rule-rail")).marginLeft) > 0 && parseFloat(getComputedStyle(document.querySelector(".dr-rule-rail")).marginBottom) > 0'), 'rule rail should be inset from the left and bottom')
  assert.equal(await ui('new Set([...document.querySelectorAll(".dr-rule-rail .dr-rule-rail-actions .dr-btn")].map(n => Math.round(n.getBoundingClientRect().top))).size'), 1, 'add filter and add list buttons should be in one row')
  assert.equal(await ui('document.querySelector(".dr-rule-rail .dr-rail-main")?.innerText.trim()'), '热门仓库')
  assert.equal(await ui('document.querySelectorAll(".dr-rule-rail .dr-rail-item").length'), 6, 'rule rail should list the chart categories on the left')
  assert.deepEqual(await ui('[...document.querySelectorAll(".dr-rule-rail .dr-rail-name")].map(n => n.innerText.trim())'), ['TypeScript', 'JavaScript', 'Swift', 'Rust', 'Python', 'Go'])
  assert.ok(await ui('[...document.querySelectorAll(".dr-rule-rail .dr-cat-kind")].every(n => n.innerText.trim() === "筛选")'), 'default categories should be marked as filters')
  assert.equal(await ui('document.querySelectorAll(".dr-rule-rail .dr-switch").length'), 0, 'category rail should not have enable switches')
  assert.equal(await ui('document.querySelectorAll(".dr-workbench-side .dr-switch").length'), 0, 'sidebar should not have enable switches')
  assert.ok(await ui('[...document.querySelectorAll(".dr-rule-rail .dr-rail-item")].every(n => !n.classList.contains("disabled"))'), 'all added categories should be active')
  await clickText('.dr-rule-rail .dr-rail-name', 'Swift')
  await until('chart category settings', () => ui('document.querySelector(".dr-workbench-side .dr-option.selected[data-kind=chart]")?.getAttribute("data-chart") === "热门仓库" && document.querySelector(".dr-rail-item.selected .dr-rail-name")?.innerText.trim() === "Swift" && document.querySelector(".dr-workbench-pane > .dr-bar strong")?.innerText.includes("热门仓库")'))
  assert.equal(await ui('document.querySelector(".dr-cat-kind-row .set-select-label")?.innerText.trim()'), '筛选条件（继承榜单）')
  assert.ok(await ui('!!document.querySelector(".dr-workbench-pane .dr-inline-field-parser")'), 'chart category settings should keep the field parser')
  await click('.dr-rule-rail .dr-rail-main')
  await until('back to chart main rule', () => ui('!!document.querySelector(".dr-rule-rail .dr-rail-main.selected") && !document.querySelector(".dr-workbench-pane > .dr-bar strong")?.innerText.includes("筛选项设置")'))
  await clickText('.dr-rule-rail .dr-btn', '新增独立列表')
  await until('independent list settings', () => ui('document.querySelector(".dr-rail-item.selected .dr-rail-name")?.innerText.trim() === "新独立列表 1" && document.querySelector(".dr-cat-kind-row .set-select-label")?.innerText.trim() === "独立列表（自己的请求与解析）" && !!document.querySelector(".dr-workbench .dse-request-inline") && document.querySelector(".dr-workbench-pane > .dr-bar strong")?.innerText.includes("独立列表设置")'))
  assert.equal(await ui('document.querySelector(".dse-request-inline .dse-target input")?.value'), '/search/repositories', 'new independent list should start from the chart request')
  assert.ok(await ui('!!document.querySelector(".dr-workbench-pane .dr-inline-field-parser")'), 'independent list should expose its own field parser')
  await click('.dr-rule-rail .dr-rail-main')
  await until('new list shown in rule rail', () => ui('document.querySelectorAll(".dr-rule-rail .dr-rail-item").length === 7 && [...document.querySelectorAll(".dr-rule-rail .dr-cat-kind")].some(n => n.innerText.trim() === "独立列表") && !!document.querySelector(".dr-rule-rail .dr-rail-main.selected")'))
  await clickText('.dr-rule-rail .dr-rail-name', '新独立列表 1')
  await until('new independent list selected', () => ui('document.querySelector(".dr-cat-kind-row .set-select-label")?.innerText.trim() === "独立列表（自己的请求与解析）" && document.querySelector(".dr-rail-item.selected .dr-rail-name")?.innerText.trim() === "新独立列表 1"'))
  await click('.dr-editor [data-action=remove-block]')
  await until('new independent list removed', () => ui('!document.querySelector(".dr-workbench-pane > .dr-bar strong")?.innerText.includes("独立列表设置")'))
  await click('.dr-rule-rail .dr-rail-main')
  await until('back to chart main after list cleanup', () => ui('document.querySelectorAll(".dr-rule-rail .dr-rail-item").length === 6 && !!document.querySelector(".dr-rule-rail .dr-rail-main.selected")'))
  await clickText('.dr-workbench-tabs .task-tabs button', '测试结果')
  await until('chart preview result', () => ui('!!document.querySelector(".dr-workbench .dr-preview")'))
  await clickText('.dr-workbench-tabs .task-tabs button', '规则信息')
  await clickText('.dr-workbench-side [data-request="base"] .dr-pick', '基础请求')
  await until('list rules tab', () => ui('!!document.querySelector(".dr-editor .dr-requests") && !!document.querySelector(".dr-editor .dr-inline-field-parser")'))
  assert.ok(await ui('!!document.querySelector(".dr-workbench .dse-request-inline")'), 'base request info should be embedded in rule info')
  assert.equal(await ui('!!document.querySelector(".dse-request-inline .dse-sample")'), false, 'duplicate trial variables and request preview should not be shown inline')
  assert.ok(await ui('!!document.querySelector(".dse-request-inline .dse-request-inline-status")'), 'inline request editor should keep a validity status line')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-endpoint").length'), 0, 'request info must not open through a jump button')
  assert.equal(await ui('document.querySelectorAll(".dse-request-inline select").length'), 0, 'inline request editor must use the shared Select')
  assert.ok(await ui('document.querySelectorAll(".dse-request-inline .set-select").length >= 2'), 'request method and auth should use the shared Select')
  assert.equal(await ui('document.querySelector(".dse-request-inline .dse-target input")?.value'), '/repos/{owner}/{repo}')
  await shot('32-discovery-request-shared-select')
  await setInput('.dse-request-inline .dse-target input', '/repos/{owner}/{repo}/contributors')
  await wait(250)
  await clickText('.dr-workbench-side [data-request="search"] .dr-pick', '搜索请求')
  await until('search request inline editor', () => ui('!!document.querySelector(".dse-request-inline") && document.querySelector(".dr-workbench-side .dr-option.selected")?.innerText.includes("搜索请求")'))
  await clickText('.dr-workbench-side [data-request="base"] .dr-pick', '基础请求')
  await until('request path applied inline', () => ui('document.querySelector(".dse-request-inline .dse-target input")?.value === "/repos/{owner}/{repo}/contributors"'))
  await setInput('.dse-request-inline .dse-target input', '/repos/{owner}/{repo}')
  await wait(250)
  await clickText('.dr-workbench-tabs .task-tabs button', '对象验证')
  await until('verify pane', () => ui('!!document.querySelector(".dr-verify-pane input")'))
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-top-test").length'), 0, 'run test button should be hidden outside rule info')
  assert.ok(await ui('!document.querySelector(".dr-verify-pane.dr-well")'), 'verify pane should not use the well background class')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-verify-pane")).backgroundColor'), 'rgba(0, 0, 0, 0)', 'verify pane should have no background')
  const verifyLayout = JSON.parse(await ui('(() => { const p=document.querySelector(".dr-verify-pane").getBoundingClientRect(); const ta=document.querySelector(".dr-verify-pane textarea").getBoundingClientRect(); const side=document.querySelector(".dr-workbench-side").getBoundingClientRect(); return JSON.stringify({ paneBottom: Math.round(p.bottom), sideBottom: Math.round(side.bottom), taBottom: Math.round(ta.bottom), taHeight: Math.round(ta.height) }) })()'))
  assert.ok(Math.abs(verifyLayout.taBottom - verifyLayout.sideBottom) <= 1, 'sample response should align with the sidebar bottom')
  assert.ok(verifyLayout.taHeight > 200, 'sample response should stretch to fill the remaining height')
  await setInput('.dr-verify-pane input', 'https://github.com/cli/cli')
  await clickText('.dr-workbench-tabs .task-tabs button', '规则信息')
  await until('rule info before test', () => ui('!!document.querySelector(".dr-top-test") && !!document.querySelector(".dr-workbench .dr-inline-field-parser")'))
  await click('.dr-editor .dr-btn.test')
  await until('mismatch error', () => ui('!!document.querySelector(".dr-editor [role=status].dr-error")'))
  assert.match(await text('.dr-editor [role=status].dr-error'), /不一致|不匹配/)
  await clickText('.dr-workbench-tabs .task-tabs button', '对象验证')
  await until('verify pane again', () => ui('!!document.querySelector(".dr-verify-pane input")'))
  await setInput('.dr-verify-pane input', 'https://github.com/octocat/Hello-World')
  await clickText('.dr-workbench-tabs .task-tabs button', '规则信息')
  await until('rule info before retest', () => ui('!!document.querySelector(".dr-top-test") && !!document.querySelector(".dr-workbench .dr-inline-field-parser")'))
  await click('.dr-editor .dr-btn.test')
  await until('rule test pass', () => ui('!!document.querySelector(".dr-editor [role=status].dr-success")'))
  assert.equal(await ui('document.querySelector(".dr-workbench-tabs .task-tabs button.active")?.innerText.trim()'), '测试结果')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-top-test").length'), 0, 'run test button should be hidden on test result tab')
  await until('trial result tab', () => ui('!!document.querySelector(".dr-workbench .dr-trial")'))
  await clickText('.dr-workbench-side [data-kind="tab"] .dr-pick', '概览')
  await until('detail tab info', () => ui('!!document.querySelector(".dr-workbench-side .dr-option.selected[data-kind=tab]")'))
  await clickText('.dr-workbench-tabs .task-tabs button', '测试结果')
  await until('detail preview tabs', () => ui('document.querySelectorAll(".dr-preview .dr-chips button").length === 4'))
  assert.ok(await ui('(() => { const kids=[...document.querySelector(".dr-workbench-pane").children]; return kids.findIndex(n=>n.classList.contains("dr-preview")) < kids.findIndex(n=>n.classList.contains("dr-trial")); })()'), 'detail preview should appear above the run result')
  assert.equal(await ui('document.querySelector(".dr-preview .dr-chips button.selected")?.innerText.trim()'), '概览')
  await clickText('.dr-preview .dr-chips button', '版本发布')
  await until('preview tab switched', () => ui('document.querySelector(".dr-preview .dr-chips button.selected")?.innerText.trim() === "版本发布" && document.querySelector(".dr-preview")?.innerText.includes("v1.0")'))
  assert.equal(await ui('document.querySelector(".dr-workbench-tabs .task-tabs button.active")?.innerText.trim()'), '测试结果')
  await clickText('.dr-workbench-side [data-kind="base"] .dr-pick', '基础信息')
  await ui('(() => { const label = [...document.querySelectorAll(".dr-editor .dr-base-pane .field > label")].find(l => l.innerText.trim() === "来源名称"); const el = label.parentElement.querySelector("input"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(el, "GitHub 开源"); el.dispatchEvent(new Event("input", { bubbles: true })); })()')
  await clickText('.dr-workbench-side [data-request="base"] .dr-pick', '基础请求')
  await until('rule info for retest', () => ui('!!document.querySelector(".dr-top-test") && !!document.querySelector(".dr-editor .dr-requests")'))
  await click('.dr-editor .dr-btn.test')
  await until('rule test pass 2', () => ui('!!document.querySelector(".dr-editor .dr-success")'))
  await click('.dr-editor .dr-btn.primary')
  await until('rule saved', async () => (await state()).rules.find((r) => r.id === 'github')?.name === 'GitHub 开源')
  assert.match((await state()).rules.find((r) => r.id === 'github')?.icon || '', /^data:image\/png;base64,/)
  await until('custom source icon in rule list', () => ui('!!document.querySelector(".dr-manager .dr-rules-table .dr-source .db-icon img")'))
  assert.ok((await state()).rollbackIds.includes('github'))
  await shot('07-discovery-rules')

  // Start from the source, not the manager: exercise the editor, persisted rule and rendered layout together.
  await click('.db-nav[title="GitHub 开源"]')
  await until('GitHub network view after rule save', () => ui('document.querySelector(".db-title")?.innerText.includes("GitHub 开源") && !!document.querySelector(".db-row .db-open")'), 15000)
  const githubDefault = await sourcePage()
  assert.deepEqual(githubDefault.actions, ['configure', 'add'])
  assert.ok(githubDefault.columns.includes('metric'))
  const headerControls = await ui(`(() => {
    const head = document.querySelector('.source-page-head')
    const controls = head.querySelector('.source-page-controls')
    const add = head.querySelector('[data-page-action=add]')
    return {
      status: !!controls?.querySelector('.db-status'),
      refresh: !!controls?.querySelector('.db-icon-btn'),
      inToolbar: !!document.querySelector('.source-tools .db-status, .source-tools [data-page-tool=status], .source-tools [data-page-tool=refresh]'),
      beforeAdd: !!controls && !!add && !!(controls.compareDocumentPosition(add) & Node.DOCUMENT_POSITION_FOLLOWING),
    }
  })()`)
  assert.deepEqual(headerControls, { status: true, refresh: true, inToolbar: false, beforeAdd: true },
    '状态与刷新应在页头，并在添加按钮左侧')
  await openPageEditor()
  assert.deepEqual(await ui('[...document.querySelectorAll(".dr-workbench-tabs [data-page-tab]")].map(n => n.innerText.trim())'), ['筛选排版', '列表排版'], 'page layout uses filter/list tabs')
  assert.equal(await ui('document.querySelector(".dr-page-layout-head strong")?.innerText.trim()'), '页面布局', 'page layout title sits above the tabs')
  assert.equal(await ui('document.querySelector(".dr-page-layout-head").getBoundingClientRect().top < document.querySelector(".dr-workbench-topline").getBoundingClientRect().top'), true, 'page layout title is above tabs')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-page-layout-head")).borderBottomWidth'), '0px', 'page layout title has no divider')
  assert.equal(await ui('!!document.querySelector(".dr-workbench-topline [data-action=reset-page]")'), true, 'restore defaults sits beside page tabs')
  assert.equal(await ui('document.querySelector(".dr-workbench-topline [data-action=reset-page]").getBoundingClientRect().left > document.querySelector(".dr-workbench-tabs").getBoundingClientRect().right'), true, 'restore defaults is right of tabs')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-top-test").length'), 0, 'page layout has no run-test button')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-filter-conditions")).borderTopWidth'), '0px', 'no extra divider above filter conditions')
  assert.ok(await ui('!!document.querySelector(".dr-filter-conditions [data-filter-id=search] [data-filter-scenes-toggle]")'), 'page editor exposes filter block scene dropdown')
  assert.ok(await ui('!!document.querySelector(".dr-filter-conditions [data-filter-id=search] .set-select")'), 'page editor exposes filter block account conditions')
  assert.equal(await ui('document.querySelectorAll(".dr-block-editor-head").length'), 0, 'filter conditions heading and add picker are removed')
  assert.deepEqual(await ui('[...document.querySelectorAll(".dr-block-table-head span")].map(n => n.innerText.trim()).filter(Boolean)'), ['筛选器 / 工具', '控件形态', '位置', '显示场景', '账号状态', '所属榜单'], 'filter blocks have an aligned table header')
  assert.equal(await ui('document.querySelector(".dr-block-table-head").getBoundingClientRect().top < document.querySelector(".dr-block-row").getBoundingClientRect().top'), true, 'table header sits above filter rows')
  const columnAlignment = await ui('(() => { const heads = [...document.querySelectorAll(".dr-block-table-head span")].map(n => Math.round(n.getBoundingClientRect().left)); const cells = [...document.querySelector(".dr-block-row[data-tool=charts]").children].map(n => Math.round(n.getBoundingClientRect().left)); return { heads, cells } })()')
  assert.equal(columnAlignment.heads.length, columnAlignment.cells.length, 'filter row has one cell per table header')
  assert.ok(columnAlignment.heads.every((left, i) => Math.abs(left - columnAlignment.cells[i]) <= 1), 'filter controls align under table headers: ' + JSON.stringify(columnAlignment))
  assert.ok(await ui('!!document.querySelector(".dr-block-row[data-tool=charts] [data-filter-control] .set-select")'), 'page editor exposes view tab/dropdown control')
  assert.ok(await ui('!!document.querySelector(".dr-block-row[data-tool=charts] [data-filter-zone] .set-select")'), 'page editor exposes filter placement control')
  assert.ok(await ui('!!document.querySelector(".dr-block-row[data-tool=charts] [data-filter-charts] button")'), 'page editor exposes chart condition control')
  await click('.dr-block-row[data-tool=charts] [data-filter-charts-toggle]')
  await until('chart condition choices', () => ui('!!document.querySelector(".popover-layer .dropdown-menu [data-filter-chart=trending]")'))
  await click('.popover-layer .dropdown-menu [data-filter-chart=trending]')
  await click('.popover-layer .dropdown-menu [data-filter-chart=recent]')
  assert.equal(await ui('document.querySelectorAll(".popover-layer .dropdown-menu .menu-item.checked").length'), 2, 'chart condition dropdown supports multi-select with stable chart keys')
  await click('.dr-block-row[data-tool=charts] [data-filter-charts-toggle]')
  await until('chart condition dropdown closed', () => ui('!document.querySelector(".popover-layer")'))
  assert.match(await ui('document.querySelector(".dr-block-row[data-tool=charts] [data-filter-charts-toggle]").innerText'), /热门仓库.*最近更新/, 'chart dropdown trigger summarizes selected charts')
  assert.equal(await ui('getComputedStyle(document.querySelector(".dr-block-editor input[type=checkbox]")).appearance'), 'none', 'filter block checkbox uses project checkbox style')
  const searchSceneToggle = '.dr-filter-conditions [data-filter-id=search] [data-filter-scenes-toggle]'
  await click(searchSceneToggle)
  await until('scene dropdown choices', () => ui('!!document.querySelector(".popover-layer .dropdown-menu [data-filter-scene=list]")'))
  await click('.popover-layer .dropdown-menu [data-filter-scene=list]')
  await click('.popover-layer .dropdown-menu [data-filter-scene=search]')
  assert.equal(await ui('document.querySelectorAll(".popover-layer .dropdown-menu .menu-item.checked").length'), 2, 'scene dropdown supports multi-select')
  assert.match(await ui('document.querySelector(' + JSON.stringify(searchSceneToggle) + ').innerText'), /列表.*搜索/, 'scene dropdown trigger summarizes selected scenes')
  await click('.popover-layer .dropdown-menu [data-filter-scene=list]')
  await click('.popover-layer .dropdown-menu [data-filter-scene=search]')
  assert.equal(await ui('document.querySelectorAll(".popover-layer .dropdown-menu .menu-item.checked").length'), 0, 'scene conditions can be toggled back off')
  await click(searchSceneToggle)
  await until('scene dropdown closed', () => ui('!document.querySelector(".popover-layer")'))
  assert.equal(await ui('document.querySelector(' + JSON.stringify(searchSceneToggle) + ').innerText.trim()'), '全部场景', 'empty scene condition means all scenes')
  const columnLabel = '.dr-page-pane [data-column=title] input[name=label]'
  const toolOrder = () => ui('[...document.querySelectorAll(".dr-page-pane [data-tool]:has(input:checked)")].map(n => n.dataset.tool)')
  const defaultTools = await toolOrder()
  assert.ok(defaultTools.includes('charts') && defaultTools.indexOf('search') > defaultTools.indexOf('charts'))
  assert.ok(await ui('!!document.querySelector(".dr-block-row[data-tool=search] .dr-block-grip")'), 'filter blocks use a drag grip')
  assert.equal(await ui('document.querySelectorAll(".dr-block-row [data-move]").length'), 0, 'filter block up/down buttons are removed')
  await click('.dr-page-pane [data-tool=refresh] input[type=checkbox]')
  assert.equal(await ui('!!document.querySelector(".dr-block-row[data-tool=refresh]")'), true, 'unchecked block stays visible')
  assert.equal(await ui('document.querySelector(".dr-block-row[data-tool=refresh] input[type=checkbox]").checked'), false, 'unchecked block is disabled, not deleted')
  assert.equal(await ui('document.querySelector(".dr-block-row[data-tool=refresh]").innerText.includes("未生效")'), false, 'disabled block has no inactive text')
  await ui(`(() => {
    const rows = [...document.querySelectorAll('.dr-block-editor .dr-block-row')]
    const from = rows.findIndex(row => row.dataset.tool === 'search')
    const handle = rows[from].querySelector('.dr-block-grip')
    const hr = handle.getBoundingClientRect()
    const target = rows[0].getBoundingClientRect()
    const opts = { bubbles: true, cancelable: true, pointerId: 7, isPrimary: true, button: 0, clientX: hr.left + hr.width / 2, clientY: hr.top + hr.height / 2 }
    handle.dispatchEvent(new PointerEvent('pointerdown', opts))
    handle.dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: target.left + 40, clientY: target.top + 2 }))
    handle.dispatchEvent(new PointerEvent('pointerup', { ...opts, clientX: target.left + 40, clientY: target.top + 2 }))
    return from
  })()`)
  await until('filter block dragged', async () => (await toolOrder())[0] === 'search')
  assert.equal(await ui('window.getSelection().toString()'), '', 'dragging a filter block leaves no text selection')
  assert.equal(await ui('document.querySelector(".dr-block-editor").classList.contains("dr-block-dragging")'), false, 'drag selection lock is cleaned up after drop')
  await click('.dr-block-row[data-tool=charts] [data-filter-control] .set-select')
  await until('view control options', () => ui('!!document.querySelector(".set-select-popover")'))
  assert.equal(await ui('(() => { const pop = document.querySelector(".set-select-popover"); const item = pop?.querySelector(".menu-item"); if (!pop || !item) return false; const r = item.getBoundingClientRect(); return Number(getComputedStyle(pop).zIndex) > 100 && document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2)?.closest(".menu-item") === item })()'), true, 'condition editor dropdown opens above the rule modal overlay and is clickable')
  await clickText('.set-select-popover .menu-item', '下拉菜单')
  const editedTools = await toolOrder()
  assert.ok(editedTools.includes('search') && editedTools.indexOf('search') < editedTools.indexOf('charts'))
  assert.ok(!editedTools.includes('refresh'))
  await pageTab('list')
  await click('.dr-page-pane [data-page-action=add] input[type=checkbox]')
  await click('.dr-page-pane [data-categories=tabs]')
  await setInput('.dr-page-pane [data-column=title] input[name=label]', '开源项目')
  await setInput('.dr-page-pane [data-column=metric] input[name=label]', '获得星标')
  assert.ok(await ui('!!document.querySelector(".dr-page-columns [data-column=title] .dr-block-grip")'), 'result columns use a drag grip')
  assert.equal(await ui('document.querySelectorAll(".dr-page-columns [data-column] [data-move]").length'), 0, 'result column up/down buttons are removed')
  assert.equal(await ui('(() => { const grip = document.querySelector(".dr-page-columns [data-column=title] .dr-block-grip").getBoundingClientRect(); const field = document.querySelector(".dr-page-columns [data-column=title] .dr-page-field").getBoundingClientRect(); return grip.left < field.left })()'), true, 'column drag grip is left of the field')
  const columnCard = await ui('(() => { const row = document.querySelector(".dr-page-columns [data-column=title]"); const s = getComputedStyle(row); return { border: parseFloat(s.borderTopWidth), radius: parseFloat(s.borderTopLeftRadius), padding: parseFloat(s.paddingTop) } })()')
  assert.ok(columnCard.border > 0 && columnCard.radius > 0 && columnCard.padding > 0, 'each result column row uses card styling: ' + JSON.stringify(columnCard))
  await ui(`(() => {
    const rows = [...document.querySelectorAll('.dr-page-columns [data-column]')]
    const from = rows.findIndex(row => row.dataset.column === 'metric')
    const targetRow = rows.find(row => row.dataset.column === 'category')
    const handle = rows[from].querySelector('.dr-block-grip')
    const hr = handle.getBoundingClientRect()
    const target = targetRow.getBoundingClientRect()
    const opts = { bubbles: true, cancelable: true, pointerId: 8, isPrimary: true, button: 0, clientX: hr.left + hr.width / 2, clientY: hr.top + hr.height / 2 }
    handle.dispatchEvent(new PointerEvent('pointerdown', opts))
    handle.dispatchEvent(new PointerEvent('pointermove', { ...opts, clientX: target.left + 40, clientY: target.top + 2 }))
    handle.dispatchEvent(new PointerEvent('pointerup', { ...opts, clientX: target.left + 40, clientY: target.top + 2 }))
  })()`)
  await until('result column dragged', () => ui('[...document.querySelectorAll(".dr-page-columns [data-column]")].map(row => row.dataset.column).slice(0, 3).join(",") === "title,metric,category"'))
  await pageTab('filters')
  await shot('106-discovery-rule-page-editor')
  await click('.dr-workbench-side [data-kind=json] .dr-pick')
  await until('layout in JSON editor', () => ui('!!document.querySelector(".dr-json-input")'))
  const pageDraft = await ui('JSON.parse(document.querySelector(".dr-json-input").value).page')
  assert.equal('views' in pageDraft, false, 'page JSON no longer contains view tabs')
  assert.equal(pageDraft.categories, 'tabs')
  assert.equal(pageDraft.blocks.find(block => block.filter?.widget === 'view')?.filter.control, 'select', 'view block control is persisted')
  assert.deepEqual([...(pageDraft.blocks.find(block => block.filter?.widget === 'view')?.filter.when?.chartKeys ?? [])].sort(), ['recent', 'trending'], 'view chart conditions use stable chart keys')
  assert.deepEqual(pageDraft.toolbar, editedTools)
  assert.equal(pageDraft.blocks.find(block => block.kind === 'utility' && block.tool === 'refresh').enabled, false, 'disabled block persists in saved blocks')
  assert.deepEqual(pageDraft.actions, ['configure'])
  await click('.dr-workbench-side [data-kind=page] .dr-pick')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-top-test").length'), 0, 'page layout has no run-test button after returning from JSON')
  await click('.dr-editor .dr-btn.primary')
  await until('close saved layout editor', () => ui('!document.querySelector(".dr-editor")'))
  assert.deepEqual((await state()).rules.find(r => r.id === 'github').page, pageDraft)
  await reopenSource('GitHub 开源')
  await until('GitHub browse on reopen', () => ui('document.querySelectorAll(".db-row:not(.db-row-head)").length === 2 && !!document.querySelector(".source-category-row .apple-categories")'))
  const githubPage = await sourcePage()
  assert.equal(await ui('!!document.querySelector(".source-views")'), false, 'a single network view hides the view switch')
  assert.equal(await ui('!!document.querySelector(".source-tools .source-choice-menu")'), true, 'view block control=select renders a chart dropdown')
  assert.deepEqual(githubPage.actions, ['configure'])
  assert.ok(githubPage.tools.includes('search') && githubPage.tools.indexOf('search') < githubPage.tools.indexOf('charts'))
  assert.ok(!githubPage.tools.includes('refresh'))
  assert.equal(await ui('!!document.querySelector(".source-page-controls .db-icon-btn")'), false, '关闭刷新工具后页头不应显示刷新')
  assert.deepEqual(githubPage.columns.slice(0, 3), ['title', 'metric', 'category'])
  assert.deepEqual(githubPage.cells, githubPage.columns)
  assert.equal(await text('.db-row-head [data-page-column=title]'), '开源项目')
  assert.equal(await text('.db-row-head [data-page-column=metric]'), '获得星标')
  assert.equal(await text('.db-row .db-open'), 'octocat/Hello-World')
  await shot('105-discovery-rule-page-github')
  await openPageEditor()
  await pageTab('list')
  assert.equal(await ui(`document.querySelector('${columnLabel}').value`), '开源项目')
  await click('.dr-workbench-topline [data-action=reset-page]')
  await pageTab('filters')
  await until('restore page defaults in draft', async () => (await toolOrder()).includes('refresh'))
  assert.deepEqual(await toolOrder(), defaultTools)
  await pageTab('list')
  assert.notEqual(await ui(`document.querySelector('${columnLabel}').value`), '开源项目')
  await clickText('.dr-editor .dr-btn', '取消')
  await until('discard reset', () => ui('!document.querySelector(".dr-editor")'))
  assert.deepEqual(await sourcePage(), githubPage, '取消布局重置不应修改已保存的页面')
  await mutate({ type: 'rollbackRule', id: 'github' })
  await until('restore GitHub add action', () => ui('!!document.querySelector(".source-page-head [data-page-action=add]")'))
  await reopenSource('GitHub 开源')
  await until('restore GitHub saved repository', () => ui('!!document.querySelector(".db-row .db-open")'))
  assert.deepEqual(await sourcePage(), githubDefault)
  console.log('PASS GitHub 页面布局：可视化修改 / JSON 联动 / 验证保存 / 重开加载 / 重置取消 / 回退')

  // Custom source: refusal must not issue a request; approval allows one read and returns a real result.
  const initialDialogCount = dialogCalls.length
  const custom = normalizeRule({ id: 'demo', name: '示例站点', type: 'repo', version: '1.0.0', enabled: true, interval: 'manual', domain: 'example.org', apiDomain: 'example.org', path: '/items/{id}', linkPatterns: ['/items/{id}'], request: { method: 'GET', path: '/items/{id}' }, sample: { data: { id: 'demo-1', title: '示例条目', author: '测试作者', metric: '7' } }, map: { title: 'data.title', author: 'data.author', metric: 'data.metric' }, parser: { root: 'data', fields: [{ key: 'id', path: 'id', type: 'string', required: true, fallback: '' }, { key: 'title', path: 'title', type: 'string', required: true, fallback: '' }, { key: 'author', path: 'author', type: 'string', required: false, fallback: '' }, { key: 'metric', path: 'metric', type: 'string', required: false, fallback: '' }] }, charts: [{ label: '条目', enabled: true, mode: 'source', limit: 20, path: '/items', request: { method: 'GET', path: '/items' }, parser: { root: 'items', sample: { items: [{ id: 'demo-1', title: '示例条目', author: '测试作者', metric: '7' }] }, fields: [{ key: 'id', path: 'id', type: 'string', required: true, fallback: '' }, { key: 'title', path: 'title', type: 'string', required: true, fallback: '' }, { key: 'author', path: 'author', type: 'string', required: false, fallback: '' }, { key: 'metric', path: 'metric', type: 'string', required: false, fallback: '' }] } }], categories: [], tabs: [{ label: '概览', kind: 'overview', enabled: true, path: '', field: '' }] })
  await mutate({ type: 'saveRule', rule: custom })
  consent = false
  let denied = ''
  try { await query({ source: 'demo', kind: 'list', chart: '条目' }) } catch (error) { denied = String(error.message || error) }
  assert.match(denied, /未允许|拒绝|Not allowed/i)
  assert.equal(requests.some((u) => u.includes('example.org')), false, 'denied custom host must not receive a request')
  assert.equal(dialogCalls.length, initialDialogCount + 1)
  consent = true
  const customResult = await query({ source: 'demo', kind: 'list', chart: '条目' })
  assert.equal(customResult.items.length, 1)
  assert.equal(customResult.items[0].uid, 'demo:repo:demo-1')
  assert.equal(customResult.items[0].title, '示例条目')
  assert.ok(requests.some((u) => u.startsWith('https://example.org/items')))
  await mutate({ type: 'save', item: customResult.items[0] })
  assert.ok((await state()).items.some((x) => x.uid === 'demo:repo:demo-1'))

  // A custom source exercises all parameter types without any Apple-specific fields.
  const parameterized = structuredClone(custom)
  parameterized.params = [
    { name: 'market', label: '市场', type: 'select', default: 'global', persist: true,
      options: [{ value: 'global', label: '全球' }, { value: 'asia', label: '亚洲', pinned: true }] },
    { name: 'topics', label: '主题', type: 'multi-select', default: ['design'], persist: true,
      options: [{ value: 'design', label: '设计' }, { value: 'code', label: '开发' },
        ...Array.from({ length: 24 }, (_, i) => ({ value: `topic${i}` }))] },
    { name: 'edition', label: '版本', type: 'text', default: 'stable' },
    { name: 'rating', label: '最低评分', type: 'number', default: '3.5' },
  ]
  parameterized.charts[0].request.query = { market: '{market}', topics: '{topics}', edition: '{edition}', rating: '{rating}' }
  parameterized.page.blocks = [...parameterized.page.blocks,
    ...parameterized.params.map(param => ({ kind: 'filter', filter: { id: 'param:' + param.name, widget: 'param', ref: param.name } }))]
  await mutate({ type: 'saveRule', rule: parameterized })
  const openParams = async () => {
    await click('.db-nav[title="示例站点"]')
    await until('source query controls', () => ui('document.querySelectorAll(".db-param").length === 4'))
  }
  await openParams()
  const market = '.db-param[data-param=market] .set-select'
  const topics = '.db-param[data-param=topics] .set-select'
  const enterParam = async (name, value) => {
    const selector = `.db-param[data-param=${name}] input`
    await setInput(selector, value)
    // The test window is not foregrounded, so focus()/blur() do not dispatch focusout reliably.
    const event = name === 'rating' ? 'new FocusEvent("focusout", { bubbles: true })' : 'new KeyboardEvent("keydown", { key: "Enter", bubbles: true })'
    await ui(`document.querySelector('${selector}').dispatchEvent(${event})`)
    assert.equal(await ui(`document.querySelector('${selector}').value`), value)
  }
  await click(market)
  await until('pinned market first', () => ui('document.querySelector(".set-select-popover .menu-item")?.innerText.includes("亚洲")'))
  await click('.set-select-popover .menu-item')
  await click(topics)
  await checkSearchScroll()
  await setInput('.dr-param-multi-menu .set-select-search', '开发')
  await click('.dr-param-multi-menu [data-value=code]')
  await setInput('.dr-param-multi-menu .set-select-search', '')
  await until('both topics checked', () => ui('document.querySelectorAll(".dr-param-multi-menu [aria-selected=true]").length === 2'))
  await click(topics)
  await enterParam('rating', '4.5')
  await enterParam('edition', 'beta')
  await until('custom source response', () => ui('!!document.querySelector(".db-status") && !!document.querySelector(".db-open")'))
  assert.deepEqual(Object.fromEntries(new URL(requests.at(-1)).searchParams), { market: 'asia', topics: 'design,code', edition: 'beta', rating: '4.5' })
  await shot('99-discovery-query-params')
  await enterParam('edition', 'nightly')
  await until('param switch refetch', () => new URL(requests.at(-1)).searchParams.get('edition') === 'nightly')
  await click('.db-nav[title="GitHub 开源"]')
  await until('leave parameterized source', () => ui('!document.querySelector(".db-param")'))
  await openParams()
  assert.match(await text(market), /亚洲/)
  assert.match(await text(topics), /开发/)
  assert.deepEqual(await ui('[...document.querySelectorAll(".db-param-input")].map(n => n.value)'), ['stable', '3.5'])
  parameterized.params[0].options.pop()
  parameterized.params[1].persist = false
  await mutate({ type: 'saveRule', rule: parameterized })
  await until('invalid and unremembered selections reset', async () => (await text(market)).includes('全球') && !(await text(topics)).includes('开发'))
  console.log('PASS 自定义来源：单选置顶 / 多选 / 文本 / 数字 / 请求重查 / 偏好与失效回退')

  // Legacy view declarations are discarded; layout still controls the network grid.
  const originalDemo = await sourcePage()
  const demoRequests = requests.length
  const demoPage = {
    views: [{ kind: 'saved', label: '旧收藏' }, { kind: 'browse', label: '资料卡片' }], initial: 'saved', actions: ['configure'],
    toolbar: ['charts'], categories: 'menu', layout: 'grid',
    columns: [{ field: 'title' }, { field: 'author', label: '创作者' }, { field: 'metric', label: '热度' }],
  }
  await mutate({ type: 'saveRule', rule: { ...parameterized, page: demoPage } })
  const migratedPage = (await state()).rules.find((r) => r.id === 'demo')?.page
  assert.equal('views' in migratedPage, false, 'saving discards legacy view declarations')
  assert.equal('initial' in migratedPage, false)
  await reopenSource('示例站点')
  await until('custom grid on reopen', () => ui('document.querySelectorAll(".db-grid .db-card").length === 1'), 15000)
  const cards = await sourcePage()
  assert.equal(await ui('!!document.querySelector(".source-views")'), false)
  assert.deepEqual(cards.actions, ['configure'])
  assert.deepEqual(cards.tools, ['charts'])
  assert.deepEqual(cards.cells, ['title', 'author', 'metric'])
  assert.equal(await text('.db-card .db-open'), '示例条目')
  assert.match(await text('.db-card [data-page-column=author]'), /测试作者/)
  assert.match(await text('.db-card [data-page-column=metric]'), /7/)
  assert.ok(await ui('!document.querySelector(".db-params, .db-search, .db-card .db-actions")'))
  assert.ok(requests.length >= demoRequests, 'network view may reuse a cached chart response')
  await shot('107-discovery-rule-page-custom')
  await mutate({ type: 'rollbackRule', id: 'demo' })
  await until('restore custom source controls and list', () => ui('document.querySelectorAll(".db-param").length === 4 && !!document.querySelector(".db-row .db-open")'))
  assert.deepEqual(await sourcePage(), originalDemo)
  console.log('PASS 自定义页面布局：旧视图清理 / 网络卡片字段与顺序 / 隐藏参数 / 列表回退')

  // Xiaohongshu guest recommendation/search works without login; account modules still need one. A local login page exercises the built-in browser cookie capture.
  const xhsMissing = await ui("window.desktopApi.discovery.query({source:'red',kind:'list',chart:'我的收藏'}).then(() => '', (error) => error.message)")
  assert.match(xhsMissing, /需要先登录账号/)
  assert.equal(requests.some((u) => u.includes('xiaohongshu')), false)
  const xhsOriginalRule = (await state()).rules.find(r => r.id === 'red')
  assert.equal(xhsOriginalRule.recipeVersion, 4)
  assert.equal(xhsOriginalRule.auth.required, undefined, 'Xiaohongshu rule no longer requires login')
  assert.equal('requiresAccount' in xhsOriginalRule.charts.find(chart => chart.label === '推荐'), false, 'anonymous exploration makes the recommendation chart guest-capable')
  assert.equal(xhsOriginalRule.provider, 'xiaohongshu')
  assert.equal(xhsOriginalRule.auth.loginUrl, 'https://www.xiaohongshu.com/login')
  await click('.db-nav[title="小红书"]')
  await until('xhs guest recommendation cards', () => ui('document.querySelectorAll(".db-xhs-card").length === 2 && [...document.querySelectorAll(".db-xhs-card .db-xhs-title")].some(n => n.innerText.includes("匿名推荐：设计灵感")) && [...document.querySelectorAll(".db-xhs-card .db-xhs-title")].some(n => n.innerText.includes("匿名推荐：视频灵感"))'), 15000)
  assert.equal(await ui('!!document.querySelector(".db-error")'), false, 'signed-out source page no longer shows a login error')
  assert.equal(await ui('document.querySelector(".source-categories button[aria-pressed=true]")?.innerText.trim()'), '推荐', 'anonymous recommendation tab lives in the category row')
  assert.equal(await ui('document.querySelectorAll(".sa-chart-tab").length'), 0, 'no separate recommendation chart tab above categories')
  assert.equal(await ui('!!document.querySelector(".db-more")'), true, 'anonymous recommendation exposes the next-page button')
  assert.equal(await ui('document.querySelector(".db-search input")?.placeholder'), '搜索小红书公开笔记')
  assert.equal(await ui('!!document.querySelector(".db-param[data-param=sort]")'), false, 'guest recommendation/search hides the signed-only sort control')
  assert.equal(await ui('!!document.querySelector(".db-param[data-param=noteType]")'), false, 'type filter is search-only, not shown on recommendation')
  await shot('08d0-discovery-xhs-guest-recommendation')
  assert.deepEqual(await ui('[...document.querySelectorAll(".source-categories button")].map(n => n.innerText.trim())'), ['推荐', '穿搭', '美食', '彩妆', '影视', '职场', '情感', '家居', '游戏', '旅行', '健身', '视频'], '推荐 and official explore channels share one tab row')
  await clickText('.source-categories button', '穿搭')
  await until('xhs channel feed loaded', () => ui('document.querySelectorAll(".db-xhs-card").length === 2 && [...document.querySelectorAll(".db-xhs-card .db-xhs-title")].some(n => n.innerText.includes("穿搭频道：设计灵感"))'), 15000)
  assert.equal(await ui('document.querySelector(".source-categories button[aria-pressed=true]")?.innerText.trim()'), '穿搭')
  assert.ok(requests.some(u => u.includes('/explore?channel_id=homefeed.fashion_v3')), 'channel category reads the official channel_id feed')
  await clickText('.source-categories button', '推荐')
  await until('xhs recommendation channel reset', () => ui('document.querySelectorAll(".db-xhs-card").length === 2 && [...document.querySelectorAll(".db-xhs-card .db-xhs-title")].some(n => n.innerText.includes("匿名推荐：设计灵感"))'), 15000)
  assert.equal(await ui('document.querySelector(".source-categories button[aria-pressed=true]")?.innerText.trim()'), '推荐')
  await setInput('.db-search input', '设计公开')
  await click('.db-search button[type=submit]')
  await until('xhs guest search cards', () => ui('document.querySelectorAll(".db-xhs-card").length === 2 && [...document.querySelectorAll(".db-xhs-card .db-xhs-title")].some(n => n.innerText.includes("公开搜索：设计素材库")) && [...document.querySelectorAll(".db-xhs-card .db-xhs-title")].some(n => n.innerText.includes("公开搜索：视频素材库"))'), 15000)
  await until('xhs guest cover', () => ui('(() => { const img=document.querySelector(".db-xhs-cover > img"); return !!img && img.complete && img.naturalWidth > 0 })()'), 15000)
  const guestSearch = xhsRequests.find(r => r.url === 'https://bws.xiaohongshu.com/api/growth/browser/search/result')
  assert.ok(guestSearch && JSON.parse(guestSearch.body).keyword === '设计公开' && JSON.parse(guestSearch.body).xhsBrowserChannel === 'default' && JSON.parse(guestSearch.body).note_type === '0', 'guest search uses the anonymous browser gateway body with the default type')
  assert.equal(guestSearch.headers.Cookie, undefined, 'guest search does not send account cookies')
  assert.equal('sort' in JSON.parse(guestSearch.body), false, 'hidden sort filter is stripped from the guest search request')
  assert.equal(xhsRequests.some(r => r.url.endsWith('/api/sns/web/v1/search/notes')), false, 'guest search does not call the signed search API')
  const chooseGuestType = async (label, expectedTitles) => {
    await click('.db-param[data-param=noteType] .set-select')
    await until('xhs note type menu', () => ui('!!document.querySelector(".set-select-popover")'))
    await clickText('.set-select-popover .menu-item', label)
    await until('xhs note type ' + label, () => ui(`document.querySelectorAll(".db-xhs-card").length === ${expectedTitles.length} && ${JSON.stringify(expectedTitles)}.every(title => [...document.querySelectorAll(".db-xhs-card .db-xhs-title")].some(node => node.innerText.includes(title)))`), 15000)
  }
  await chooseGuestType('视频', ['公开搜索：视频素材库'])
  assert.equal(JSON.parse(xhsRequests.filter(r => r.url === 'https://bws.xiaohongshu.com/api/growth/browser/search/result').at(-1).body).note_type, '1')
  await chooseGuestType('图文', ['公开搜索：设计素材库'])
  assert.equal(JSON.parse(xhsRequests.filter(r => r.url === 'https://bws.xiaohongshu.com/api/growth/browser/search/result').at(-1).body).note_type, '2')
  await chooseGuestType('全部', ['公开搜索：设计素材库', '公开搜索：视频素材库'])
  assert.equal(JSON.parse(xhsRequests.filter(r => r.url === 'https://bws.xiaohongshu.com/api/growth/browser/search/result').at(-1).body).note_type, '0')
  await click('.db-xhs-card .db-open')
  await until('xhs guest detail summary', () => ui('document.querySelector(".dd-drawer .dd-guest-note")?.innerText.includes("未登录") && document.querySelector(".dd-drawer .dd-prose")?.innerText.includes("公开搜索摘要：素材库整理方法。")'), 15000)
  await until('xhs guest detail cover', () => ui('(() => { const img=document.querySelector(".dd-image-tile img"); return !!img && img.complete && img.naturalWidth > 0 })()'), 15000)
  assert.deepEqual(await ui('[...document.querySelectorAll(".dd-drawer .dd-tabs button")].map(n => n.innerText.trim())'), ['内容'], 'guest detail is a search summary instead of signed-only tabs')
  assert.equal(xhsRequests.some(r => r.url.endsWith('/api/sns/web/v1/feed')), false, 'guest detail does not call the signed feed API')
  await shot('08d-discovery-xhs-guest-search')
  await click('.dd-head button[aria-label="关闭详情"]')
  await until('xhs guest drawer closed', () => ui('!document.querySelector(".dd-drawer")'), 15000)
  await click('.task-search-clear')
  await until('xhs guest search cleared', () => ui('document.querySelector(".db-search input")?.value === "" && document.querySelectorAll(".db-xhs-card").length === 2 && [...document.querySelectorAll(".db-xhs-card .db-xhs-title")].some(n => n.innerText.includes("匿名推荐：设计灵感"))'), 15000)
  assert.equal(await ui('!!document.querySelector(".db-param[data-param=noteType]")'), false, 'type filter returns to search-only after clearing')
  await click('.source-page-head .source-account-btn')
  await until('xhs account modal', () => ui('!!document.querySelector(".dd-account-modal")'))
  assert.ok(await ui('!!document.querySelector(".dd-account-modal [data-account-login=browser]")'), 'cookie sources offer built-in browser login')
  await wait(600)
  await shot('08d-discovery-xhs-browser-login')
  testingNotesLogin = true
  await click('.dd-account-modal [data-account-login=browser]')
  // The browser can close as soon as cookies exist. Commit the simulated sign-in only after observing its window.
  await until('xhs login window', () => notesLoginSession && BrowserWindow.getAllWindows().some(win => win !== main &&
    win.webContents.session === notesLoginSession && win.webContents.getURL() === xhsOriginalRule.auth.loginUrl), 15000)
  for (const [name, value] of [['a1', 'abcdefghijklmnopqrstuvwxyz0123456789abcdefghijklmnopqr'], ['web_session', 'login-session-value']]) {
    await notesLoginSession.cookies.set({ url: xhsOriginalRule.auth.loginUrl, name, value, secure: true, httpOnly: true })
  }
  await until('xhs browser account saved', async () => {
    const accountsNow = await ui('window.desktopApi.discovery.accounts()')
    return accountsNow.accounts.some(account => account.channel === 'red' && account.status === 'active')
  }, 30000)
  await until('xhs account modal closed after login', () => ui('!document.querySelector(".dd-account-modal")'), 15000)
  testingNotesLogin = false
  await until('xhs feed cards', () => ui('document.querySelectorAll(".db-xhs-card").length === 1 && document.querySelector(".db-xhs-card .db-open")?.innerText.includes("如何搭建自己的设计素材库")'), 15000)
  await until('xhs cover thumbnail', () => ui('(() => { const img = document.querySelector(".db-xhs-cover > img"); return !!img && img.complete && img.naturalWidth > 0 && img.src.startsWith("fishbone-media://discovery-icon/") })()'), 15000)
  assert.ok(await ui('(() => { const icon = document.querySelector(".db-xhs-cover-fallback img"); return icon?.src.startsWith("data:image/") && icon.width === 56 && icon.height === 56 })()'), 'embedded source icon retains its own dimensions behind the cover')
  await until('xhs author avatar', () => ui('(() => { const img = document.querySelector(".db-xhs-author img"); return !!img && img.complete && img.naturalWidth > 0 && img.src.startsWith("fishbone-media://discovery-icon/") })()'), 15000)
  assert.equal(await ui('!!document.querySelector(".db-xhs-card .db-xhs-likes") && document.querySelector(".db-xhs-card .db-xhs-likes").innerText.includes("1.2万")'), true, 'XHS gallery card shows cover, author and likes')
  await until('xhs account chip', () => ui('document.querySelector(".source-page-head .source-account-btn")?.innerText.includes("小红书账号")'), 15000)
  assert.ok(xhsRequests.some(r => r.url.endsWith('/api/sns/web/v1/homefeed') && r.headers['x-s']?.startsWith('XYS_') && r.headers['x-rap-param']?.startsWith('ByQ') && /a1=abcdefghijklmnopqrstuvwxyz/.test(r.headers.Cookie) && /web_session=login-session-value/.test(r.headers.Cookie)), 'XHS feed is signed with the cookie captured by the built-in browser')
  await shot('08-discovery-xhs-feed')
  const collectionInfo = await ui('window.desktopApi.collections.paths()')
  assert.equal(collectionInfo.discovery, mediaCacheRoot, 'discovery collection path replaces the old app folder with Asset/Find')
  assert.equal('projects' in collectionInfo, false, 'the old app collection folder setting is gone')
  // Account modules: signed-in Xiaohongshu exposes saved notes, liked notes and albums.
  await click('.source-account-btn')
  await until('xhs account modules', () => ui('[...document.querySelectorAll(".dropdown-menu .menu-item")].some(n => n.innerText.includes("我的收藏")) && [...document.querySelectorAll(".dropdown-menu .menu-item")].some(n => n.innerText.includes("我的点赞")) && [...document.querySelectorAll(".dropdown-menu .menu-item")].some(n => n.innerText.includes("我的专辑"))'))
  assert.match(await text('.dropdown-menu'), /账号模块[\s\S]*我的收藏[\s\S]*我的点赞[\s\S]*我的专辑/)
  assert.equal(await ui('document.querySelectorAll(".dropdown-menu .menu-item .dropdown-item-check").length'), 3, 'account module rows reserve a right-side check slot')
  await clickText('.dropdown-menu .menu-item', '我的收藏')
  await until('xhs saved chart first page only', () => ui('document.querySelectorAll(".db-xhs-card").length === 1 && document.querySelector(".db-xhs-card .db-xhs-title")?.innerText.includes("我的收藏笔记")'), 15000)
  assert.equal(await ui('[...document.querySelectorAll(".sa-chart-tab")].some(n => n.innerText.includes("我的收藏"))'), false, 'account modules stay out of top-level chart tabs')
  assert.equal(await ui('document.querySelector(".db-xhs-card .db-xhs-likes")?.innerText.includes("42")'), true, 'saved note card shows its like count')
  const savedCalls = xhsRequests.filter(r => r.url.includes('/api/sns/web/v2/note/collect/page'))
  assert.equal(savedCalls.length, 1, 'saved module loads only the first page until asked')
  assert.ok(savedCalls[0].url.includes('user_id=me-uid') && savedCalls[0].headers['x-s']?.startsWith('XYS_'), 'saved notes request is signed and user-scoped')
  assert.equal(await ui('!!document.querySelector(".db-more")'), true, 'saved module offers a manual next-page button')
  await shot('08a-discovery-xhs-account-saved')
  await click('.db-more')
  await until('xhs saved manual next page', () => ui('document.querySelectorAll(".db-xhs-card").length === 2 && [...document.querySelectorAll(".db-xhs-card .db-xhs-title")].some(n => n.innerText.includes("我的收藏笔记二"))'), 15000)
  const savedCallsAfter = xhsRequests.filter(r => r.url.includes('/api/sns/web/v2/note/collect/page'))
  assert.equal(savedCallsAfter.length, 2, 'clicking next page loads the next cursor page')
  assert.ok(savedCallsAfter[1].url.includes('cursor=saved-next'), 'manual next page uses the cursor returned by the first page')
  assert.equal(await ui('!!document.querySelector(".db-more")'), false, 'last page hides the next button')
  await click('.source-account-btn')
  await until('xhs likes module', () => ui('[...document.querySelectorAll(".dropdown-menu .menu-item")].some(n => n.innerText.includes("我的点赞"))'))
  await until('xhs active module check on right', () => ui('(() => { const item=[...document.querySelectorAll(".dropdown-menu .menu-item")].find(n=>n.innerText.includes("我的收藏")); const check=item?.querySelector(".dropdown-item-check[data-checked=true] svg"); const label=item?.querySelector(".dropdown-item-label"); if(!item||!check||!label) return false; const c=check.getBoundingClientRect(), l=label.getBoundingClientRect(), i=item.getBoundingClientRect(); return c.left > l.right && c.right <= i.right && i.right - c.right <= 16; })()'))
  assert.equal(await ui('document.querySelectorAll(".dropdown-menu .menu-item .dropdown-item-check[data-checked=true]").length'), 1, 'only the active account module is checked')
  await shot('08a1-discovery-xhs-account-menu-check-right')
  await clickText('.dropdown-menu .menu-item', '我的点赞')
  await until('xhs liked chart', () => ui('document.querySelector(".db-xhs-card .db-xhs-title")?.innerText.includes("我的点赞笔记")'), 15000)
  assert.equal(await ui('!!document.querySelector(".db-xhs-card .db-xhs-play")'), true, 'flat liked video note keeps its video marker')
  assert.ok(xhsRequests.some(r => r.url.includes('/api/sns/web/v1/note/like/page') && r.url.includes('user_id=me-uid')), 'liked notes request is user-scoped')
  await click('.source-account-btn')
  await until('xhs albums module', () => ui('[...document.querySelectorAll(".dropdown-menu .menu-item")].some(n => n.innerText.includes("我的专辑"))'))
  await clickText('.dropdown-menu .menu-item', '我的专辑')
  await until('xhs albums chart', () => ui('document.querySelectorAll(".db-xhs-card.db-xhs-album").length === 2 && document.querySelector(".db-xhs-card.db-xhs-album .db-xhs-title")?.innerText.includes("我的专辑一")'), 15000)
  assert.equal(await ui('document.querySelector(".db-xhs-card.db-xhs-album .db-xhs-likes")?.innerText.includes("12 篇笔记")'), true, 'album card shows its note count')
  assert.equal(await ui('!!document.querySelector(".db-xhs-card.db-xhs-album .db-xhs-actions")'), false, 'album cards do not expose note-only save actions')
  assert.ok(xhsRequests.some(r => r.url.includes('/api/sns/web/v1/board/user') && r.url.includes('user_id=me-uid')), 'albums request is user-scoped')
  await shot('08a2-discovery-xhs-account-albums')
  assert.equal(xhsRequests.filter(r => r.url.includes('/api/sns/web/v2/user/me')).length, 1, 'the current user id is resolved once for all account modules')
  await clickText('.sa-chart-tab', '推荐')
  await until('xhs feed restored', () => ui('document.querySelectorAll(".db-xhs-card").length === 1 && document.querySelector(".db-xhs-card .db-open")?.innerText.includes("如何搭建自己的设计素材库")'), 15000)
  // Feed note opens as an image article: two trusted CDN images, topics, stats and metadata.
  await click('.db-xhs-card .db-open')
  await until('xhs image detail', () => ui('document.querySelector(".dd-drawer .dd-prose")?.innerText.includes("详情正文")'), 15000)
  await until('xhs article images', () => ui('(() => { const imgs=[...document.querySelectorAll(".dd-image-tile img")]; return imgs.length===2 && imgs.every(img=>img.complete && img.naturalWidth>0) })()'), 15000)
  await until('xhs image cache ready', () => ui('(() => { const btn=document.querySelector(".dd-drawer .dd-foot-cache-button"); return btn?.dataset.cacheState === "ready" && btn.innerText.trim() === "立即缓存" && btn.disabled === false })()'), 15000)
  assert.equal(cachedMediaFiles().length, 0, 'opening the detail alone does not download media')
  assert.equal(openDialogResult, null, 'the cache control does not open a folder picker')
  assert.equal(await ui('!!document.querySelector(".dd-article-download-all, .dd-image-download, .dd-article-extra .dd-article-download")'), false, 'manual download controls are replaced by the cache action')
  assert.equal(await ui('!!document.querySelector(".dd-drawer .dd-cache-bar, .dd-drawer .dd-cache-message")'), false, 'the old content cache bar is removed')
  assert.ok(await ui('(() => { const foot=document.querySelector(".dd-drawer .dd-foot"); const btn=foot?.querySelector(".dd-foot-cache-button"); const save=foot?.querySelector(".btn-primary"); const rect=btn?.getBoundingClientRect(); const saveRect=save?.getBoundingClientRect(); return !!btn && !!rect && rect.top >= 0 && rect.bottom <= window.innerHeight && (!save || (!!saveRect && Math.abs(rect.top - saveRect.top) < 4 && rect.right <= saveRect.left + 1)) })()'), 'cache button sits in the footer immediately left of 收藏 and is visible')
  await until('previous toast cleared before cache-ready shot', () => ui('!document.querySelector(".toast-item")'), 6000)
  await shot('08b-discovery-xhs-detail')
  await click('.dd-foot-cache-button')
  await until('xhs image cache progress shown', () => ui('(() => { const btn=document.querySelector(".dd-drawer .dd-foot-cache-button"); const progress=document.querySelector(".dd-drawer .dd-foot-cache-progress"); const value=Number(progress?.getAttribute("aria-valuenow")); return btn?.dataset.cacheState === "caching" && !!progress && value > 0 && value < 100 && btn.innerText.includes("缓存中") && btn.disabled === true })()'), 10000)
  await shot('08b0-discovery-xhs-caching')
  await until('xhs image cache complete', () => ui('(() => { const btn=document.querySelector(".dd-drawer .dd-foot-cache-button"); const imgs=[...document.querySelectorAll(".dd-image-tile img")]; return btn?.dataset.cacheState === "cached" && btn.innerText.trim() === "已缓存" && btn.disabled === false && btn.title === "打开缓存目录" && imgs.length===2 && imgs.every(img=>img.src.startsWith("fishbone-media://discovery-media/") && img.complete && img.naturalWidth>0) })()'), 20000)
  assert.deepEqual(cachedMediaFiles().filter(f => f.name.startsWith('image-')).map(f => f.size).sort((a, b) => a - b), [fs.statSync(path.join(__dirname, 'fixtures', 'xhs-cover-2.png')).size, fs.statSync(path.join(__dirname, 'fixtures', 'xhs-cover-1.png')).size].sort((a, b) => a - b), 'clicking cache stores both images with original bytes')
  await shot('08b0a-discovery-xhs-media-cached')
  assert.deepEqual(await ui('[...document.querySelectorAll(".dd-drawer .dd-tabs button")].map(n=>n.innerText.trim())'), ['内容', '评论', '作者'], 'XHS detail exposes article, comments and author blocks')
  assert.match(await text('.dd-topics'), /#设计/)
  assert.match(await text('.dd-stats'), /1\.2万/)
  assert.match(await text('.dd-article-meta'), /2026-01-01 00:00/)
  assert.match(await text('.dd-article-meta'), /上海/)
  assert.ok(xhsRequests.some(r => r.url.endsWith('/api/sns/web/v1/feed') && r.body.includes('xsec-feed-token') && r.body.includes('67fca12045')), 'feed detail request carries note token and id')
  // Image click reuses the shared project MediaLightbox and portals it to the document body.
  await click('.dd-image-open')
  await until('xhs shared lightbox', () => ui('(() => { const box = document.querySelector("body > .ins-lightbox"); const img = box?.querySelector("img"); return !!img && img.complete && img.naturalWidth > 0 })()'), 15000)
  assert.match(await ui('document.querySelector("body > .ins-lightbox img")?.getAttribute("src") || ""'), /^fishbone-media:\/\/discovery-media\//, 'shared lightbox reuses the cached local image')
  assert.equal(await ui('!!document.querySelector(".dd-drawer .ins-lightbox")'), false, 'shared lightbox mounts outside the detail drawer')
  await shot('08b1-discovery-xhs-lightbox')
  await wait(150)
  await ui('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))')
  await until('xhs lightbox escaped', () => ui('!document.querySelector(".ins-lightbox") && !!document.querySelector(".dd-drawer")'), 15000)
  await click('.dd-image-open')
  await until('xhs shared lightbox reopened', () => ui('!!document.querySelector("body > .ins-lightbox img")'), 15000)
  await click('.ins-lightbox')
  await until('xhs lightbox clicked closed', () => ui('!document.querySelector(".ins-lightbox") && !!document.querySelector(".dd-drawer")'), 15000)
  assert.equal(await ui('!!document.querySelector(".dd-article-download-all, .dd-image-download, .dd-article-extra .dd-article-download")'), false, 'the detail exposes no manual download button after caching')
  // Outside-click close: clicks inside the drawer and on its resize grip keep it open; clicking the page closes it.
  for (const selector of ['.dd-hero h2', '.task-drawer-grip', '.dd-article-text']) {
    await ui('document.querySelector(' + JSON.stringify(selector) + ').dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 }))')
  }
  await wait(120)
  assert.equal(await ui('!!document.querySelector(".dd-drawer")'), true, 'inside clicks and the resize grip keep the discovery drawer open')
  await ui('document.querySelector(".db-search input").dispatchEvent(new MouseEvent("mousedown", { bubbles: true, cancelable: true, detail: 1 }))')
  await until('xhs drawer closed by outside click', () => ui('!document.querySelector(".dd-drawer")'), 15000)
  assert.equal(await ui('!!document.querySelector(".db-search input")'), true, 'XHS page exposes signed search')
  // Reopen from the local result cache: images come from the cache protocol and the feed API is not called again.
  const xhsImageUid = 'red:note:67fca12045'
  const feedBeforeReopen = xhsRequests.filter(r => r.url.endsWith('/api/sns/web/v1/feed')).length
  await click('.db-xhs-card .db-open')
  await until('xhs cached detail reopened with cached state', () => ui('(() => { const btn=document.querySelector(".dd-drawer .dd-foot-cache-button"); return document.querySelector(".dd-drawer .dd-prose")?.innerText.includes("详情正文") && btn?.dataset.cacheState === "cached" && btn?.innerText.trim() === "已缓存" && btn.disabled === false })()'), 10000)
  await until('xhs cached images reopened locally', () => ui('(() => { const imgs=[...document.querySelectorAll(".dd-image-tile img")]; return imgs.length===2 && imgs.every(img=>img.src.startsWith("fishbone-media://discovery-media/") && img.complete && img.naturalWidth>0) })()'), 15000)
  assert.equal(xhsRequests.filter(r => r.url.endsWith('/api/sns/web/v1/feed')).length, feedBeforeReopen, 'reopening a cached detail does not refetch the feed API')
  assert.match(await text('.dd-query'), /缓存/, 'reopened detail reports its cached state')
  await shot('08b2b-discovery-xhs-cached-detail')
  // Saving pins the cache; removing the favorite drops the files and cached result together.
  await click('.dd-foot .btn-primary')
  await until('xhs image saved', async () => (await state()).items.some(item => item.uid === xhsImageUid), 15000)
  assert.ok(cachedMediaFiles().some(file => file.name === 'image-0.png'), 'saving a favorite keeps its cached media')
  await until('favorites manifest contains saved item', () => {
    try {
      const manifest = JSON.parse(fs.readFileSync(favoritesFile, 'utf8'))
      return manifest.items.some(item => item.uid === xhsImageUid) && Array.isArray(manifest.groups) && manifest.version === 1
    } catch { return false }
  }, 10000)
  await mutate({ type: 'remove', uid: xhsImageUid })
  await until('xhs image favorite cache cleared', () => cachedMediaFiles().length === 0, 15000)
  await until('favorites manifest drops removed item', () => {
    try { return !JSON.parse(fs.readFileSync(favoritesFile, 'utf8')).items.some(item => item.uid === xhsImageUid) } catch { return false }
  }, 10000)
  assert.equal((await state()).items.some(item => item.uid === xhsImageUid), false, 'removing the favorite removes it from the database')
  await click('.dd-head button[aria-label="关闭详情"]')
  await until('xhs drawer closed after cache checks', () => ui('!document.querySelector(".dd-drawer")'), 15000)
  await setInput('.db-search input', '设计')
  await click('.db-search button[type=submit]')
  await until('xhs search result', () => ui('document.querySelectorAll(".db-xhs-card").length === 1 && document.querySelector(".db-xhs-card .db-open")?.innerText.includes("设计素材库：搜索结果")'), 15000)
  await until('xhs search cover', () => ui('(() => { const img = document.querySelector(".db-xhs-cover > img"); return !!img && img.complete && img.naturalWidth > 0 })()'), 15000)
  const searchCall = xhsRequests.find(r => r.url.endsWith('/api/sns/web/v1/search/notes'))
  assert.ok(searchCall && JSON.parse(searchCall.body).keyword === '设计', 'search request carries keyword')
  assert.equal(JSON.parse(searchCall.body).note_type, '0', 'signed search carries the default type')
  assert.equal(await ui('document.querySelector(".db-param[data-param=noteType] .set-select-label")?.innerText.trim()'), '全部', 'signed search exposes the type filter')
  await shot('08a-discovery-xhs-search')
  // The search note is a video; the same article block switches to a native player.
  await click('.db-xhs-card .db-open')
  await until('xhs video detail', () => ui('!!document.querySelector(".dd-drawer video.dd-video") && document.querySelector(".dd-drawer .dd-prose")?.innerText.includes("详情正文")'), 15000)
  await until('xhs video metadata', () => ui('(() => { const v=document.querySelector(".dd-drawer video.dd-video"); return !!v && v.readyState >= 1 && v.duration > 1 })()'), 20000)
  await until('xhs video cache ready', () => ui('(() => { const v=document.querySelector(".dd-drawer video.dd-video"); const btn=document.querySelector(".dd-drawer .dd-foot-cache-button"); return !!v && v.readyState >= 1 && v.duration > 1 && btn?.dataset.cacheState === "ready" && btn?.innerText.trim() === "立即缓存" && btn.disabled === false })()'), 15000)
  assert.equal(cachedMediaFiles().length, 0, 'opening the video detail does not auto-cache')
  assert.equal(xhsMediaFetches.some(url => new URL(url).pathname.endsWith('/stream/xhs-video.mp4')), false, 'video is not downloaded before clicking cache')
  await click('.dd-foot-cache-button')
  await until('xhs video cache progress shown', () => ui('(() => { const btn=document.querySelector(".dd-drawer .dd-foot-cache-button"); const progress=document.querySelector(".dd-drawer .dd-foot-cache-progress"); const value=Number(progress?.getAttribute("aria-valuenow")); return btn?.dataset.cacheState === "caching" && !!progress && value > 0 && value < 100 && btn.innerText.includes("缓存中") && btn.disabled === true })()'), 10000)
  await shot('08b3a-discovery-xhs-video-caching')
  await until('xhs video cache complete', () => ui('(() => { const v=document.querySelector(".dd-drawer video.dd-video"); const btn=document.querySelector(".dd-drawer .dd-foot-cache-button"); return !!v && btn?.dataset.cacheState === "cached" && btn?.innerText.trim() === "已缓存" && btn.disabled === false && v.src.startsWith("fishbone-media://discovery-media/") && v.readyState >= 1 && v.duration > 1 })()'), 30000)
  assert.ok(xhsMediaFetches.some(url => new URL(url).pathname.endsWith('/stream/xhs-video.mp4')), 'video selector picks the progressive EF4 mp4 for caching, not the fmp4 segment')
  assert.ok(xhsMediaFetches.every(url => !url.includes('.m4s')), 'fmp4 segments are never fetched')
  assert.equal(cachedMediaFiles().filter(file => file.name === 'video-0.mp4').length, 1, 'clicking cache stores the video mp4')
  assert.equal(cachedMediaFiles().find(file => file.name === 'video-0.mp4').size, fs.statSync(path.join(__dirname, 'fixtures', 'xhs-video.mp4')).size, 'cached video matches fixture bytes')
  await ui('(() => { const v=document.querySelector(".dd-drawer video.dd-video"); v.muted = true; v.currentTime = 0.8 })()')
  await until('xhs cached video seek', () => ui('(() => { const v=document.querySelector(".dd-drawer video.dd-video"); return v.currentTime >= 0.79 && !v.error })()'), 10000)
  const localPlay = await ui('(async () => { const v=document.querySelector(".dd-drawer video.dd-video"); v.muted = true; try { await v.play(); await new Promise(resolve => setTimeout(resolve, 300)); return { paused: v.paused, time: v.currentTime, error: v.error ? v.error.message : null } } catch (error) { return { error: String(error) } } })()')
  assert.equal(localPlay.error, null, 'cached video plays through the local protocol')
  assert.equal(localPlay.paused, false, 'cached video is playing')
  assert.ok(localPlay.time > 0.05, 'cached video advances its playback position')
  await ui('document.querySelector(".dd-drawer video.dd-video").pause()')
  assert.equal(await ui('document.querySelectorAll(".dd-drawer .dd-image-tile").length'), 0, 'video note does not show its cover as an image grid')
  assert.match(await text('.dd-drawer .dd-head'), /小红书/)
  assert.ok(xhsRequests.some(r => r.url.endsWith('/api/sns/web/v1/feed') && r.body.includes('xsec-search-token') && r.body.includes('67fca12046')), 'detail feed request carries the search note token and id')
  await until('favorite toast cleared before video shot', () => ui('!document.querySelector(".toast-item")'), 6000)
  await shot('08b3-discovery-xhs-video-detail')
  await clickText('.dd-drawer .dd-tabs button', '评论')
  await until('xhs comments', () => ui('document.querySelector(".dd-drawer .dd-prose")?.innerText.includes("这套分类方法很实用")'), 15000)
  await shot('08c-discovery-xhs-comments')
  await clickText('.dd-drawer .dd-tabs button', '作者')
  await until('xhs author tab', () => ui('[...document.querySelectorAll(".dd-drawer .dd-record")].some(n => n.innerText.includes("示例作者"))'), 15000)
  assert.ok(requestHeaders.some(entry => entry.url.includes('/api/sns/web/v2/comment/page') && entry.headers['x-s'] && !entry.headers['x-rap-param']), 'comment GET is signed')
  assert.ok(xhsRequests.every(r => !r.url.includes('api/open/pgy')), 'old placeholder endpoint is never called')
  await click('.dd-head button[aria-label="关闭详情"]')
  await until('xhs drawer closed', () => ui('!document.querySelector(".dd-drawer")'), 15000)
  assert.deepEqual([...new Set(requests.map((u) => new URL(u).hostname))].sort(), ['api.github.com', 'bws.xiaohongshu.com', 'edith.xiaohongshu.com', 'example.org', 'www.xiaohongshu.com'])
  // Detail blocks can also be stacked in configured tab order instead of switched by tabs.
  const redForStack = (await state()).rules.find(r => r.id === 'red')
  await mutate({ type: 'saveRule', rule: { ...redForStack, page: { ...redForStack.page, detailLayout: 'stack' } } })
  // Saving a rule clears the transient detail previews; refill them from the search result before opening.
  await query({ source: 'red', kind: 'search', keyword: '设计' })
  await click('.db-xhs-card .db-open')
  await until('xhs stacked detail', () => ui('document.querySelectorAll(".dd-stack .dd-block").length === 3 && !document.querySelector(".dd-tabs") && !!document.querySelector(".dd-stack .dd-article")'), 15000)
  assert.deepEqual(await ui('[...document.querySelectorAll(".dd-stack .dd-block-title")].map(n => n.innerText.trim())'), ['内容', '评论', '作者'])
  await shot('08b4-discovery-xhs-stacked')
  await assert.rejects(() => ui('window.desktopApi.discovery.downloadMedia({urls:["https://evil.example/x.png"]})'), /允许的域名/, 'download rejects untrusted media hosts')
  await click('.dd-head button[aria-label="关闭详情"]')
  await until('xhs drawer closed after stacked detail', () => ui('!document.querySelector(".dd-drawer")'), 15000)
  await mutate({ type: 'saveRule', rule: xhsOriginalRule })
  await click('.db-nav-foot button')
  await until('notes rule manager', () => ui('!!document.querySelector(".dr-manager")'))
  const notesCopy = { ...xhsOriginalRule, id: 'notes-reader', name: '笔记副本', categories: xhsOriginalRule.categories.slice(0, 1) }
  await importFile(JSON.stringify(notesCopy))
  assert.match(await text('.dr-import-preview'), /bws\.xiaohongshu\.com/)
  await click('.dr-import-confirm')
  await click('.db-nav[title="笔记副本"]')
  await until('imported guest notes', () => ui('document.querySelectorAll(".db-xhs-card").length === 2'))
  assert.equal(await ui('document.querySelectorAll(".source-categories button").length'), 2)
  assert.equal(await ui('!!document.querySelector(".source-account-chip-active")'), false, 'a new rule cannot use the primary account')
  const guestCopy = await query({ source: notesCopy.id, kind: 'list', chart: '推荐' })
  assert.equal(guestCopy.items[0].src, notesCopy.id)
  assert.equal(guestCopy.items[0].card, 'note')
  assert.match(guestCopy.items[0].uid, /^notes-reader:note:/)
  await assert.rejects(query({ source: notesCopy.id, kind: 'list', chart: '我的收藏' }), /登录/)
  await click('.db-nav[title="全部收藏"]')
  await mutate({ type: 'removeRule', id: notesCopy.id })
  console.log('PASS 小红书 JSON 副本：独立来源、频道裁剪、游客浏览和账号隔离')
  console.log('PASS 规则：三模块 / 对象不匹配拦截 / 保存回退 / 自定义域名拒绝与允许 / 小红书浏览器登录与签名在线浏览');

  // Settings → Integrations → Discovery rules reuses the complete rule manager and editor.
  await click('.fn-settings')
  await until('settings rail', () => ui('!!document.querySelector(".settings-rail")'))
  const settingsLabels = await ui('[...document.querySelectorAll(".settings-rail .rail-nav-item")].map(n => n.innerText.trim())')
  assert.ok(settingsLabels.includes('发现规则'), 'settings integrations must expose discovery rules')
  await until('discovery collection setting', () => ui('document.querySelector(".settings-content")?.innerText.includes("发现收藏目录") && document.querySelector(".settings-content")?.innerText.includes("Asset/Find")'), 10000)
  assert.equal(await ui('[...document.querySelectorAll(".set-item-path .t")].some(n => n.innerText.includes("项目收藏目录"))'), false, 'the old app collection folder setting is removed')
  await clickText('.settings-rail .rail-nav-item', '发现规则')
  await until('settings discovery rules', () => ui('!!document.querySelector(".settings-discovery-rules .dr-manager")'), 15000)
  await dragFiles('.settings-rules-head', [githubFile, playFile])
  await until('FBS batch preview in settings', () => ui('document.querySelectorAll(".dr-batch-entry").length === 2'))
  assert.ok(await ui('!!document.querySelector(".fn-settings.active") && !document.querySelector(".folder-import")'))
  await click('.dr-import-cancel')
  await until('stay in settings', () => ui('!document.querySelector(".dr-import") && !!document.querySelector(".settings-rules-head")'))
  assert.equal((await text('.settings-content h4')).trim(), '发现规则')
  assert.equal(await ui('!!document.querySelector(".settings-discovery-rules .grouped-stats.dr-rules-table.dash-code-repos")'), true, 'rules list reuses the grouped stats list from the code page')
  assert.deepEqual(await ui('[...document.querySelectorAll(".settings-discovery-rules .grouped-stats-grid.is-head .grouped-cell")].map(n => n.innerText.trim())'), ['数据源', '已启用的规则', '版本', '更新频率', '管理'])
  assert.ok(await ui('(() => { const stats=document.querySelector(".settings-discovery-rules .grouped-stats"); const head=[...stats.querySelectorAll(".grouped-stats-grid.is-head .grouped-cell")].at(-1); const cells=[...stats.querySelectorAll(".dr-rule-row .grouped-cell:last-child")]; return head.scrollWidth<=head.clientWidth+1 && cells.length>0 && cells.every(c=>c.scrollWidth<=c.clientWidth+1 && c.getBoundingClientRect().right <= stats.getBoundingClientRect().right) })()'), 'actions column and its header fit without clipping')
  assert.ok(await ui('(() => { const h=document.querySelector(".settings-rules-head").getBoundingClientRect(); const t=document.querySelector(".settings-discovery-rules .dr-toolbar").getBoundingClientRect(); const r=document.querySelector(".settings-discovery-rules .grouped-stats").getBoundingClientRect(); return Math.abs(t.left-h.left)<=1 && Math.abs(r.left-h.left)<=1 && Math.abs(t.right-h.right)<=1 && Math.abs(r.right-h.right)<=1 })()'), 'rules table left and right edges align with the header above')
  assert.deepEqual(await ui('[...document.querySelectorAll(".settings-rules-head .settings-rules-actions .dr-btn")].map(n => n.innerText.trim())'), ['运行记录', '导入', '批量导出', '添加规则'])
  await click('.settings-rules-head .dr-batch-export')
  await until('settings export selection', () => ui('!!document.querySelector(".dr-export .dr-batch-all")'))
  await click('.dr-export .modal-close')
  assert.ok(await ui('(() => { const buttons=[...document.querySelectorAll(".settings-rules-actions .dr-btn")]; const log=buttons.find(n=>n.innerText.includes("运行记录")); const imp=buttons.find(n=>n.innerText.includes("导入")); return !!log && !!imp && log.getBoundingClientRect().right <= imp.getBoundingClientRect().left })()'), 'run logs button sits left of import')
  assert.equal(await ui('!!document.querySelector(".settings-discovery-rules .dr-summary")'), false, 'the old rules footer (active count + logs link) is removed')
  await shot('10-discovery-settings-rules')
  assert.ok(await ui('(() => { const h = document.querySelector(".settings-rules-head h4").getBoundingClientRect(); const a = document.querySelector(".settings-rules-actions").getBoundingClientRect(); return a.left > h.right && Math.abs(a.top - h.top) < 20 })()'))
  await clickText('.settings-rules-actions .dr-btn', '运行记录')
  await until('rule logs project drawer', () => ui('!!document.querySelector(".dr-logs-drawer.task-drawer") && !!document.querySelector(".task-drawer-grip") && !!document.querySelector(".module-body.body-pushed")'), 5000)
  await wait(350)
  assert.ok(await ui('(() => { const d=document.querySelector(".dr-logs-drawer").getBoundingClientRect(); const gap=window.innerWidth-d.right; return d.left > window.innerWidth/2 && gap >= 0 && gap <= 20 && d.height >= window.innerHeight - 80 && d.width >= 400 })()'), 'run logs reuse the right-side project drawer')
  assert.ok(await ui('document.querySelectorAll(".dr-logs-drawer .dr-log").length > 0'), 'right drawer lists run logs')
  assert.ok(await ui('!!document.querySelector(".module-body.body-pushed") && parseFloat(getComputedStyle(document.querySelector(".module-body")).paddingRight) > 300'), 'settings content is pushed beside the shared drawer')
  assert.equal(await ui('!!document.querySelector(".dr-logs-overlay")'), false, 'logs drawer uses the project DrawerShell rather than a custom overlay')
  assert.equal(await ui('!!document.querySelector(".overlay .dr-logs")'), false, 'logs no longer open as a centered modal')
  await shot('10b-discovery-settings-rule-logs-drawer')
  await ui('window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }))')
  await until('rule logs drawer closed by escape', () => ui('!document.querySelector(".dr-logs-drawer") && !document.querySelector(".module-body.body-pushed")'), 5000)
  assert.equal(await ui('getComputedStyle(document.querySelector(".settings-discovery-rules .dr-manager > .dr-bar:first-child")).display'), 'none')
  assert.ok(await ui('document.querySelectorAll(".settings-discovery-rules .dr-rule-row").length >= 4'))
  await clickText('.settings-discovery-rules .dr-source', 'GitHub 开源')
  await until('settings rule editor', () => ui('!!document.querySelector(".dr-editor")'))
  assert.equal(await ui('!!document.querySelector(".dr-editor .dr-requests")'), false, 'base tab should only contain source basics')
  await clickText('.dr-workbench-side [data-request="base"] .dr-pick', '基础请求')
  await until('list rules field parser', () => ui('!!document.querySelector(".dr-editor .dr-requests") && !!document.querySelector(".dr-editor .dr-inline-field-parser")'))
  assert.ok(await ui('!!document.querySelector(".dr-editor .dr-inline-field-parser")'), 'field mapping must be inline in the rule editor')
  assert.equal(await ui('!!document.querySelector(".dr-editor .dr-inline-field-head svg")'), false, 'field mapping heading should not have a leading icon')
  assert.ok(await ui('!!document.querySelector(".dr-editor .dr-inline-field-section .dr-request-hint")'), 'field mapping should include a short description under the heading')
  assert.ok(await ui('(() => { const r=document.querySelector(".dr-editor .dse-request-inline").getBoundingClientRect(); const f=document.querySelector(".dr-editor .dr-inline-field-section").getBoundingClientRect(); return f.top - r.bottom >= 20 })()'), 'field mapping section should have more space above it')
  assert.equal(await ui('!!document.querySelector(".dr-editor .dr-inline-field-parser .drf-preview")'), false, 'parsed result preview should be unified into the test result tab')
  assert.ok(await ui('document.querySelector(".dr-editor .dr-inline-field-parser [data-mapping] .dse-names input").getBoundingClientRect().height <= 23'), 'field name and key inputs should stay compact')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-inline-field-parser select, .dr-editor .dr-inline-field-parser input[type=checkbox]").length'), 0, 'field parser should not use native select or checkbox')
  assert.ok(await ui('document.querySelectorAll(".dr-editor .dr-inline-field-parser .dse-map .set-select").length > 0'), 'field types should use the shared Select')
  assert.equal(await ui('document.querySelectorAll(".dr-editor .dr-inline-field-parser .dse-map .switch").length'), 0, 'required flags should no longer use the old Switch')
  assert.ok(await ui('document.querySelectorAll(".dr-editor .dr-inline-field-parser .dse-required .set-select").length > 0'), 'required flags should use the same shared Select as type')
  assert.equal(await ui('document.querySelector(".dr-editor .dr-inline-field-parser .dse-required .set-select-label")?.innerText.trim()'), '必填')
  await ui('document.querySelector(".dr-editor .dr-inline-field-parser .dse-required .set-select")?.click()')
  await until('required select menu', () => ui('!!document.querySelector(".set-select-popover .menu-item")'))
  assert.deepEqual(await ui('[...document.querySelectorAll(".set-select-popover .menu-item")].map(n => n.innerText.trim())'), ['必填', '选填'])
  await ui('document.querySelector(".dr-editor .dr-inline-field-parser .dse-required .set-select")?.click()')
  await until('required select menu closed', () => ui('!document.querySelector(".set-select-popover")'))
  await ui('document.querySelector(".dr-editor .dr-inline-field-section")?.scrollIntoView({ block: "start" })')
  await shot('16-discovery-inline-field-parser-top')
  assert.equal(await ui('!!document.querySelector(".dr-editor .dr-fields")'), false, 'old field summary list should be replaced')
  const fieldRowsBefore = await ui('document.querySelectorAll(".dr-editor .dr-inline-field-parser [data-mapping]").length')
  await clickText('.dr-editor .dr-inline-field-parser .dse-section .dr-btn', '新增字段')
  await until('inline field added', () => ui('document.querySelectorAll(".dr-editor .dr-inline-field-parser [data-mapping]").length === ' + (fieldRowsBefore + 1)))
  assert.equal(await ui('!!document.querySelector(".dse-fields")'), false, 'adding a field must not open FieldEditor modal')
  assert.equal(await ui('[...document.querySelectorAll(".dr-inline-field-parser [data-mapping]")].pop()?.querySelector(".dse-names input")?.value'), '新字段 1')
  assert.ok(await ui('!!document.querySelector(".dr-inline-field-parser .drf-error")'), 'empty new path should show inline validation')
  await shot('14-discovery-inline-add-field')
  await ui('(() => { const rows=[...document.querySelectorAll(".dr-inline-field-parser [data-mapping]")]; const input=rows[rows.length-1].querySelector("[data-path]"); Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(input, "owner.login"); input.dispatchEvent(new Event("input", { bubbles: true })); })()')
  await until('inline field parsed', () => ui('!!document.querySelector(".dr-inline-field-parser .drf-status")'))
  assert.match(await text('.dr-inline-field-parser .drf-status'), /解析/)
  assert.equal(await ui('!!document.querySelector(".dr-inline-field-parser .drf-preview")'), false)
  assert.equal(await ui('!!document.querySelector(".dse-fields")'), false)
  await ui('(() => { const rows=[...document.querySelectorAll(".dr-inline-field-parser [data-mapping]")]; rows[rows.length-1].querySelector(".dr-icon.danger").click(); })()')
  await until('inline field removed', () => ui('document.querySelectorAll(".dr-editor .dr-inline-field-parser [data-mapping]").length === ' + fieldRowsBefore))
  await shot('15-discovery-inline-field-parser')
  await clickText('.dr-workbench-side [data-group="charts"] [data-kind="chart"] .dr-pick', '热门仓库')
  await until('settings chart selected', () => ui('!!document.querySelector(".dr-workbench-side .dr-option.selected[data-kind=chart]") && !!document.querySelector(".dr-editor .dr-inline-field-parser")'))
  assert.ok(await ui('!!document.querySelector(".dr-editor .dr-inline-field-parser")'), 'discovery item should also embed field mapping')
  await ui('document.querySelector(".dr-editor .dr-inline-field-section")?.scrollIntoView({ block: "start" })')
  await shot('17-discovery-tab-inline-field-parser')
  await shot('11-discovery-settings-rule-editor')
  const chartRowsBefore = await ui('document.querySelectorAll(".dr-workbench-side [data-group=charts] [data-kind=chart]").length')
  assert.ok(chartRowsBefore > 0, 'expected chart rows before deletion')
  for (let i = 0; i < chartRowsBefore; i++) {
    await ui('document.querySelector(".dr-workbench-pane [data-action=remove-block]")?.click()')
    await wait(150)
  }
  await until('empty chart list', () => ui('!!document.querySelector(".dr-workbench-pane .dr-empty")'))
  assert.equal(await ui('!!document.querySelector(".dr-editor .dr-inline-field-section")'), false, 'empty chart list must not render field parser')
  assert.ok(await ui('!!document.querySelector(".dr-editor")'), 'rule editor should stay mounted with empty chart list')
  await shot('26-discovery-empty-charts-no-crash')
  await clickText('.dr-editor .dr-btn', '取消')
  await until('settings editor closed', () => ui('!document.querySelector(".dr-editor")'))
  await click('.settings-rules-head .settings-rules-actions .dr-btn.primary')
  await until('settings new source', () => ui('!!document.querySelector(".discovery-templates")'))
  assert.deepEqual(await ui('[...document.querySelectorAll(".discovery-templates .db-icon")].map(n => n.dataset.source)'), ['apple'], 'imported sources never become built-in templates')
  assert.ok(await ui('[...document.querySelectorAll(".discovery-templates .db-icon")].every(el => { const r = el.getBoundingClientRect(); return Math.round(r.width) === 18 && Math.round(r.height) === 18 })'))
  await shot('12-discovery-settings-new-source')
  await click('.modal-close')
  await until('settings new source closed', () => ui('!document.querySelector(".discovery-templates")'))
  await clickText('.settings-discovery-rules .dr-source', 'App Store')
  await click('.dr-workbench-side [data-kind=json] .dr-pick')
  await until('long App Store JSON', () => ui('document.querySelectorAll(".dr-json-line").length > 700'))
  const originalJson = await ui('document.querySelector(".dr-json-input").value')
  // Ensure horizontal overflow even if the preset has no long lines. Leading spaces are valid JSON.
  await setInput('.dr-json-input', ' '.repeat(320) + originalJson)
  const scrollCheck = await ui(`(async () => {
    const editor = document.querySelector('.dr-json-editor')
    const input = editor.querySelector('textarea')
    const gutter = editor.querySelector('.dr-json-gutter')
    const highlight = editor.querySelector('.dr-json-highlight')
    const line = highlight.children[631]
    const number = gutter.children[631]
    const height = parseFloat(getComputedStyle(input).lineHeight)
    const pad = parseFloat(getComputedStyle(input).paddingTop)
    const frame = () => new Promise(resolve => requestAnimationFrame(resolve))
    const samples = []
    for (const offset of [0, 280, 631, 640, 700, 632, 610, 631]) {
      editor.scrollTop = offset * height
      await frame()
      const expected = input.getBoundingClientRect().top + pad + 631 * height
      samples.push(Math.max(Math.abs(number.getBoundingClientRect().top - expected), Math.abs(line.getBoundingClientRect().top - expected)))
    }
    const top = editor.scrollTop
    const left = gutter.getBoundingClientRect().left
    const start = line.getBoundingClientRect().left
    editor.scrollLeft = 80
    await frame()
    const dx = editor.scrollLeft
    const horizontalError = Math.max(Math.abs(gutter.getBoundingClientRect().left - left), Math.abs(line.getBoundingClientRect().left - start + dx))
    editor.scrollLeft = 0
    editor.scrollTop = editor.scrollHeight
    await frame()
    const endGap = editor.getBoundingClientRect().bottom - highlight.lastElementChild.getBoundingClientRect().bottom
    editor.scrollTop = top
    await frame()
    return { top, height, dx, horizontalError, endGap, drift: Math.max(...samples), internal: [input, highlight, gutter].map(n => n.scrollTop) }
  })()`)
  assert.ok(scrollCheck.top > 600 * scrollCheck.height, 'editor must scroll the entire long document')
  assert.ok(scrollCheck.drift < 1, 'line numbers, tokens and input must align during rapid scroll')
  assert.deepEqual(scrollCheck.internal, [0, 0, 0], 'no independent scroll offsets')
  assert.ok(scrollCheck.dx > 0 && scrollCheck.horizontalError < 1, 'horizontal scroll must keep the gutter fixed')
  assert.ok(scrollCheck.endGap >= 0 && scrollCheck.endGap < 24, 'last row must be visible at the bottom')
  const afterIndent = await ui(`(async () => {
    const input = document.querySelector('.dr-json-input')
    const start = input.value.split(String.fromCharCode(10)).slice(0, 631).join(String.fromCharCode(10)).length + 1
    input.focus({ preventScroll: true })
    input.setSelectionRange(start, start)
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true }))
    await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))
    return [document.querySelector('.dr-json-editor').scrollTop, input.scrollTop, input.selectionStart - start]
  })()`)
  assert.deepEqual(afterIndent, [scrollCheck.top, 0, 2], 'indentation at line 632 must not jump or scroll the input')
  await setInput('.dr-json-input', originalJson)
  await shot('101-discovery-json-scroll')
  await click('.dr-workbench-side [data-kind=base] .dr-pick')
  console.log('PASS 长 JSON 单滚动区：', scrollCheck)
  await click('.dr-param-card[data-param=country] .dr-param-toggle')
  await until('editable storefront options', () => ui('document.querySelectorAll(".dr-param-option").length === 175'))
  assert.equal(await ui('document.querySelectorAll(".dr-param-option input:checked").length'), 6)
  await ui('document.querySelector(".dr-param-section").scrollIntoView({block:"center"})')
  await shot('98-discovery-params-editor')
  await click('.dr-param-default .set-select')
  await checkSearchScroll()
  await shot('102-discovery-select-scroll')
  await setInput('.set-select-popover .set-select-search', '日本')
  await until('filtered country after scrolling', () => ui('document.querySelectorAll(".set-select-options .menu-item").length === 1 && document.querySelector(".set-select-options").scrollTop === 0'))
  await clickText('.set-select-popover .menu-item', '日本')
  await click('.dr-workbench-side [data-request=base] .dr-pick')
  await click('.dr-top-test')
  await until('new default in trial', async () => (await text('.dr-trial .dr-plan')).includes('country=jp'))
  await click('.dr-editor .modal-close')
  await until('close preset editor', () => ui('!document.querySelector(".dr-editor")'))
  await click('.settings-rules-head .settings-rules-actions .dr-btn.primary')
  await click('.discovery-templates > button:first-child')
  await click('.dr-param-head button')
  await setInput('.dr-param-names input[name=name]', 'language')
  await click('.dr-param-type .set-select')
  await clickText('.set-select-popover .menu-item', '多选')
  await click('.dr-param-options [data-action=add-option]')
  await until('new param options', () => ui('document.querySelectorAll(".dr-param-option").length === 3'))
  await click('.dr-param-card [data-action=remove-param]')
  assert.ok(await ui('!document.querySelector(".dr-param-card") && !!document.querySelector(".dr-param-head button")'))
  await click('.dr-editor .modal-close')
  console.log('PASS 查询参数：空规则新增、类型切换、编辑选项、删除、地区默认值联动试算')
  console.log('PASS 设置 → 集成 → 发现规则：入口、规则列表、三模块编辑与新增来源弹窗');
  console.log('PASS discovery native: 列表、详情、规则、授权与持久化全部通过');
  app.exit(0)
})().catch((error) => { console.error('FAIL discovery native:', error && error.stack || error); app.exit(1) })
