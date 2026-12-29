'use strict'

// After tsc: ELECTRON_RUN_AS_NODE=1 electron scripts/verify-discovery-cache.cjs
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const { test } = require('node:test')
const { DiscoveryMediaCache } = require('../dist/main/discovery/media-cache.js')
const { DiscoveryService } = require('../dist/main/discovery/service.js')
const { ProjectDatabase } = require('../dist/main/db/project-database.js')
const { discoveryUid } = require('../dist/shared/discovery.js')
const { discoveryPresets, newDiscoveryRule } = require('../dist/shared/discovery-presets.js')
const { importDiscoveryRule } = require('../dist/shared/discovery-transfer.js')
const fixtures = require('./discovery-source-fixtures.cjs')(importDiscoveryRule)

const IMAGE = fs.readFileSync(path.join(__dirname, 'fixtures', 'xhs-cover-1.png'))
const VIDEO = fs.readFileSync(path.join(__dirname, 'fixtures', 'xhs-video.mp4'))
const IMAGE_URL = 'https://sns-webpic-qc.xhscdn.com/2026/cache-a.png?sign=1'
const IMAGE_URL_B = 'https://sns-webpic-qc.xhscdn.com/2026/cache-b.png?sign=1'
const VIDEO_URL = 'https://sns-video-qc.xhscdn.com/stream/cache-v.mp4?sign=1'

function mediaFetch(log) {
  return async (input) => {
    const url = String(input)
    log.push(url)
    if (url.startsWith('https://sns-video-qc.xhscdn.com/')) return new Response(VIDEO, { status: 200, headers: { 'content-type': 'video/mp4', 'content-length': String(VIDEO.length) } })
    if (url.startsWith('https://sns-webpic-qc.xhscdn.com/')) return new Response(IMAGE, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(IMAGE.length) } })
    return new Response(null, { status: 404 })
  }
}

function freshDb() {
  const db = new ProjectDatabase(':memory:')
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'fishbone-discovery-media-'))
  return { db, root, cleanup: () => { db.close?.(); fs.rmSync(root, { recursive: true, force: true }) } }
}

test('media cache: auto-download, local range serving, restart and validation', async () => {
  const { db, root, cleanup } = freshDb()
  try {
    const calls = []
    const cache = new DiscoveryMediaCache(root, db.discovery, mediaFetch(calls))
    const uid = discoveryUid('red', 'note', 'cache-1')
    const input = { uid, title: '缓存 / 测试笔记', media: [
      { slot: 'image-0', kind: 'image', url: 'http://sns-webpic-qc.xhscdn.com/2026/cache-a.png?sign=1' },
      { slot: 'image-1', kind: 'image', url: IMAGE_URL_B },
      { slot: 'video-0', kind: 'video', url: VIDEO_URL },
    ] }
    assert.deepEqual(await cache.lookup(input), [], 'nothing is cached before the detail opens')
    const first = await cache.cache(input)
    assert.equal(first.failed.length, 0)
    const files = Object.fromEntries(first.files.map(file => [file.slot, file]))
    assert.deepEqual(Object.keys(files).sort(), ['image-0', 'image-1', 'video-0'])
    for (const file of first.files) assert.match(file.localUrl, /^fishbone-media:\/\/discovery-media\/[A-Za-z0-9_-]+\/(image|video)-\d+\?v=\d+$/)
    assert.equal(calls.length, 3, 'three media files downloaded once')
    assert.ok(calls.every(url => url.startsWith('https://')), 'HTTP CDN urls are upgraded before download')
    const record = db.discovery.getMedia(uid)
    assert.equal(record.slots['image-0'].url, IMAGE_URL)
    assert.equal(record.slots['video-0'].file, 'video-0.mp4')
    assert.ok(fs.readdirSync(path.join(root, record.dir)).includes('image-0.png'))
    assert.equal((await cache.lookup(input)).length, 3)
    const resigned = await cache.lookup({ ...input, media: input.media.map(item => ({ ...item, url: item.url + '&sig=2' })) })
    assert.equal(resigned.length, 3, 'refreshed signed URLs resolve to the same cached files')
    assert.equal((await cache.cache({ ...input, media: input.media.map(item => ({ ...item, url: item.url + '&sig=2' })) })).failed.length, 0)
    assert.equal(calls.length, 3, 'a second open and refreshed signatures do not download again')

    const video = files['video-0']
    const range = await cache.response(new Request(video.localUrl, { headers: { range: 'bytes=16-47' } }))
    assert.equal(range.status, 206)
    assert.equal(range.headers.get('content-type'), 'video/mp4')
    assert.equal(range.headers.get('content-range'), `bytes 16-47/${VIDEO.length}`)
    assert.equal(range.headers.get('accept-ranges'), 'bytes')
    assert.ok(Buffer.from(await range.arrayBuffer()).equals(VIDEO.subarray(16, 48)), 'range response returns the requested bytes')
    const full = await cache.response(new Request(video.localUrl))
    assert.equal(full.status, 200)
    assert.equal(full.headers.get('content-length'), String(VIDEO.length))
    assert.ok(Buffer.from(await full.arrayBuffer()).equals(VIDEO))
    const head = await cache.response(new Request(video.localUrl, { method: 'HEAD' }))
    assert.equal(head.status, 200)
    assert.equal(head.body, null)
    assert.equal((await cache.response(new Request(video.localUrl, { headers: { range: 'bytes=999999-' } }))).status, 416)
    const otherUid = video.localUrl.replace(Buffer.from(uid).toString('base64url'), Buffer.from(uid + '-other').toString('base64url'))
    assert.equal((await cache.response(new Request(otherUid))).status, 404, 'cache URLs are scoped to their record')

    const restarted = new DiscoveryMediaCache(root, db.discovery, async () => { throw new Error('must not refetch') })
    assert.equal((await restarted.lookup(input)).length, 3, 'restart reads cached mappings from SQLite')
    const image = (await restarted.lookup(input)).find(file => file.slot === 'image-0')
    const served = await restarted.response(new Request(image.localUrl))
    assert.ok(Buffer.from(await served.arrayBuffer()).equals(IMAGE), 'restart serves the cached image bytes')
    assert.deepEqual(await restarted.lookup({ uid, media: [{ slot: 'image-0', kind: 'image', url: 'https://sns-webpic-qc.xhscdn.com/2026/other.png' }] }), [], 'a changed media path is not served from the old slot')
    await assert.rejects(() => restarted.cache({ uid, title: 'x', media: [{ slot: 'image-0', kind: 'image', url: 'https://evil.example/x.png' }] }), /允许的域名/)
  } finally { cleanup() }
})

test('media cache: reports byte progress while downloading', async () => {
  const { db, root, cleanup } = freshDb()
  try {
    const third = Math.ceil(IMAGE.length / 3)
    const chunks = [IMAGE.subarray(0, third), IMAGE.subarray(third, third * 2), IMAGE.subarray(third * 2)]
    const fetchImpl = async () => {
      const body = new ReadableStream({
        async start(controller) {
          for (let index = 0; index < chunks.length; index++) {
            if (index) await new Promise(resolve => setTimeout(resolve, 110))
            controller.enqueue(new Uint8Array(chunks[index]))
          }
          controller.close()
        },
      })
      return new Response(body, { status: 200, headers: { 'content-type': 'image/png', 'content-length': String(IMAGE.length) } })
    }
    const cache = new DiscoveryMediaCache(root, db.discovery, fetchImpl)
    const events = []
    const result = await cache.cache({ uid: 'red:note:progress-1', title: 'Progress', media: [{ slot: 'image-0', kind: 'image', url: IMAGE_URL }] }, update => events.push(update))
    assert.equal(result.failed.length, 0)
    assert.ok(events.length >= 2, 'emits progress events')
    assert.equal(events[0].totalFiles, 1)
    assert.equal(events[0].percent, 0)
    assert.ok(events.some(event => event.percent > 0 && event.percent < 100), 'emits an intermediate byte percentage')
    assert.ok(events.some(event => event.receivedBytes > 0 && event.receivedBytes < IMAGE.length), 'emits partial byte counts')
    assert.equal(events.at(-1).percent, 100)
    assert.equal(events.at(-1).completedFiles, 1)
    assert.equal(events.at(-1).receivedBytes, IMAGE.length)
    assert.equal(events.at(-1).totalBytes, IMAGE.length)
    for (let index = 1; index < events.length; index++) assert.ok(events[index].percent >= events[index - 1].percent, 'progress never goes backwards')
  } finally { cleanup() }
})

test('discovery service: durable article snapshots beat expiry and refresh with force', async () => {
  const { db, root, cleanup } = freshDb()
  const service = { current: null }
  try {
    const presets = discoveryPresets()
    const parser = { root: 'data', fields: [{ key: 'content', label: '正文', path: 'content', type: 'string', required: false, fallback: '' }] }
    const tab = { label: '内容', kind: 'article', enabled: true, path: '/note/{id}', field: '', request: { method: 'GET', path: '/note/{id}' }, parser }
    const rule = { ...newDiscoveryRule(), id: 'cachefeed', name: '缓存测试源', enabled: true, domain: 'cache.example', apiDomain: 'cache.example', path: '/note/{id}', linkPatterns: ['/note/{id}'], request: { method: 'GET', path: '/note/{id}' }, tabs: [tab] }
    db.discovery.mutate({ type: 'saveRule', rule }, presets)
    const uid = discoveryUid('cachefeed', 'article', 'note-1')
    const item = { uid, id: 'note-1', src: 'cachefeed', type: 'article', title: '缓存笔记', author: '作者', url: 'https://cache.example/note/note-1' }
    db.discovery.mutate({ type: 'save', item }, presets)
    let now = 1760000000000
    let version = 'first'
    let apiCalls = 0
    let offline = false
    const fetchImpl = async (input) => {
      const url = new URL(String(input))
      if (url.hostname === 'cache.example') {
        apiCalls += 1
        if (offline) throw new Error('offline')
        return new Response(JSON.stringify({ data: { content: `${version} content` } }), { status: 200, headers: { 'content-type': 'application/json' } })
      }
      return new Response(null, { status: 404 })
    }
    service.current = new DiscoveryService(db, { list: () => [] }, { confirmHost: async () => true, fetchImpl, now: () => now })
    const q = { source: 'cachefeed', kind: 'tab', item, tab: '内容' }
    const first = await service.current.query(q)
    assert.equal(first.rows[0].content, 'first content')
    assert.equal(apiCalls, 1)
    assert.equal(db.discovery.getDetail(uid).tabs['内容'].result.rows[0].content, 'first content', 'a successful article tab is snapshotted in SQLite')
    version = 'second'
    now += 16 * 60_000
    const cached = await service.current.query(q)
    assert.equal(apiCalls, 1, 'an expired 15-minute cache still resolves from the durable snapshot without any network')
    assert.equal(cached.cached, true)
    assert.equal(cached.rows[0].content, 'first content')
    const forced = await service.current.query({ ...q, force: true })
    assert.equal(apiCalls, 2, 'refresh forces a fresh article request')
    assert.equal(forced.rows[0].content, 'second content')
    assert.equal(db.discovery.getDetail(uid).tabs['内容'].result.rows[0].content, 'second content')
    offline = true
    now += 16 * 60_000
    const offlineResult = await service.current.query(q)
    assert.equal(offlineResult.rows[0].content, 'second content')
    assert.equal(apiCalls, 2, 'offline article open uses the snapshot instead of trying the network')
    db.discovery.mutate({ type: 'remove', uid }, presets)
    assert.equal(db.discovery.getDetail(uid), null, 'removing the favorite drops the snapshot')
  } finally { service.current?.close(); cleanup() }
})

test('favorites lifecycle: removing a favorite forgets its media cache; pruning keeps favorites', async () => {
  const { db, root, cleanup } = freshDb()
  const calls = []
  const media = new DiscoveryMediaCache(root, db.discovery, mediaFetch(calls), { maxTotalBytes: IMAGE.length + 10 })
  const presets = discoveryPresets()
  const service = new DiscoveryService(db, { list: () => [] }, { media, confirmHost: async () => true, fetchImpl: mediaFetch(calls) })
  try {
    await fixtures.install(service, 'red')
    const uid = discoveryUid('red', 'note', 'fav-1')
    const item = { uid, id: 'fav-1', src: 'red', type: 'note', title: 'Favorite', author: '', url: 'https://www.xiaohongshu.com/explore/fav-1' }
    db.discovery.mutate({ type: 'save', item }, presets)
    db.discovery.putDetailTab(uid, '内容', { items: [], rows: [{ content: 'cached' }] }, '2026-03-01T00:00:00.000Z')
    await media.cache({ uid, title: item.title, media: [{ slot: 'image-0', kind: 'image', url: IMAGE_URL }] })
    const dir = db.discovery.getMedia(uid).dir
    assert.ok(fs.existsSync(path.join(root, dir)), 'favorite media is cached on disk')
    await service.mutate({ type: 'remove', uid })
    assert.equal(db.discovery.getMedia(uid), null, 'un-favoriting removes the media record from the database')
    assert.equal(db.discovery.getDetail(uid), null, 'un-favoriting removes the detail snapshot from the database')
    assert.equal(fs.existsSync(path.join(root, dir)), false, 'un-favoriting removes the cached files too')
    assert.equal(db.discovery.getMedia(uid), null)

    const favUid = discoveryUid('red', 'note', 'fav-2')
    const favItem = { uid: favUid, id: 'fav-2', src: 'red', type: 'note', title: 'Kept favorite', author: '', url: '' }
    db.discovery.mutate({ type: 'save', item: favItem }, presets)
    await media.cache({ uid: favUid, title: favItem.title, media: [{ slot: 'image-0', kind: 'image', url: IMAGE_URL }] })
    const unsavedUid = discoveryUid('red', 'note', 'temp-1')
    await media.cache({ uid: unsavedUid, title: 'Temporary note', media: [{ slot: 'image-0', kind: 'image', url: IMAGE_URL_B }] })
    assert.ok(db.discovery.getMedia(favUid), 'cache pressure never evicts a favorite')
    assert.equal(db.discovery.getMedia(unsavedUid), null, 'cache pressure evicts the oldest unsaved detail')
    assert.equal(fs.existsSync(path.join(root, db.discovery.getMedia(favUid).dir)), true)
  } finally { service.close(); cleanup() }
})
