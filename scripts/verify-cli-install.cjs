// node scripts/verify-cli-install.cjs. No Electron, real credentials or HOME access.
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const source = process.argv.includes('--source') || !fs.existsSync(path.join(__dirname, '../dist/main/cli-install.js'))
const { isCliSender, runCliAction } = source
  ? require('./verify-mcp-skills-resources.js').loadSource('src/main/cli-install.ts')
  : require('../dist/main/cli-install.js')

const tmp = fs.realpathSync(os.tmpdir())
const root = fs.mkdtempSync(path.join(tmp, 'fishbone-cli-install-'))
const script = path.join(root, 'FishBone App (Test) %local%', 'bin', 'fishbone')
const legacy = path.join(path.dirname(script), 'fb')
const keys = [{ id: 'k_first', token: 'token-test-a' }, { id: 'k_second', token: 'token-test-second-longer' }]
const isWin = process.platform === 'win32'
const expected = { format: 'fishbone-cli', version: 1, url: 'http://127.0.0.1:47821/mcp', token: keys[1].token, keyId: keys[1].id }
const read = file => fs.readFileSync(file, 'utf8')

function senders() {
  const frame = { url: 'app://bundle/index.html' }
  const main = { mainFrame: frame }
  const event = { sender: main, senderFrame: frame }
  assert.equal(isCliSender(event, main), true)
  assert.equal(isCliSender(event, { ...main }), false)
  assert.equal(isCliSender({ ...event, senderFrame: { ...frame } }, main), false)
  for (const url of ['invalid', 'app://bundle/pet.html', 'app://other/index.html', 'https://example.com/', 'file:///index.html']) {
    frame.url = url
    assert.equal(isCliSender(event, main), false)
    assert.equal(isCliSender(event, main, url), false)
  }
  frame.url = 'http://localhost:5173/'
  assert.equal(isCliSender(event, main), false)
  assert.equal(isCliSender(event, main, 'http://localhost:5174'), false)
  assert.equal(isCliSender(event, main, 'http://localhost:5173'), true)
}

function fixture(platform = process.platform) {
  const home = fs.mkdtempSync(path.join(root, 'home-'))
  const runtime = { home, script, platform, port: 47821, keys }
  const binDir = path.join(home, '.local', 'bin')
  const file = path.join(binDir, platform === 'win32' ? 'fishbone.cmd' : 'fishbone')
  const alias = path.join(binDir, platform === 'win32' ? 'fb.cmd' : 'fb')
  const config = path.join(home, '.config', 'fishbone', 'cli.json')
  const run = (action, keyId, overrides) => {
    const result = runCliAction({ ...runtime, ...overrides }, action, keyId)
    assert.equal(result.path, file)
    assert.equal(result.aliasPath, alias)
    assert.equal(result.binDir, binDir)
    assert.doesNotMatch(JSON.stringify(result), /token-test|"token"|"url"/i)
    return result
  }
  return { home, binDir, file, alias, config, run }
}

function lifecycle() {
  const { home, file, alias, config, run } = fixture()
  assert.equal(run('status').installed, false)
  assert.equal(run('bind', keys[1].id).reason, 'not-installed')
  assert.deepEqual(fs.readdirSync(home), [])
  assert.equal(run('install').installed, true)
  const original = fs.lstatSync(file)
  const shortcut = fs.lstatSync(alias)
  assert.equal(run('install').aliasInstalled, true)
  assert.equal(fs.lstatSync(file).ino, original.ino)
  assert.equal(fs.lstatSync(alias).ino, shortcut.ino)
  if (!isWin) {
    assert.equal(fs.readlinkSync(file), script)
    assert.equal(fs.readlinkSync(alias), script)
    fs.writeFileSync(script, '#!/usr/bin/env node\n// updated\n')
    assert.match(read(file), /updated/)
  }
  assert.equal(run('bind', keys[1].id, { port: undefined }).reason, 'mcp-offline')
  for (const input of ['missing', '', null, { keyId: keys[0].id, token: 'token-test-input' }]) {
    assert.equal(run('bind', input).reason, 'missing-key')
  }
  assert.equal(run('bind', keys[0].id, { keys: [keys[0], keys[0]] }).reason, 'missing-key')
  assert.equal(fs.existsSync(path.join(home, '.config')), false)
  assert.equal(run('bind', keys[1].id).boundKeyId, keys[1].id)
  if (!isWin) {
    assert.equal(fs.statSync(path.dirname(config)).mode & 0o777, 0o700)
    assert.equal(fs.statSync(config).mode & 0o777, 0o600)
  }
  assert.deepEqual(JSON.parse(read(config)), expected)
  for (const overrides of [{ port: 5678 }, { keys: [] }, { keys: [{ id: keys[1].id, token: 'token-test-rotated' }] }]) {
    const status = run('status', undefined, overrides)
    assert.equal(status.reason, 'stale-binding')
    assert.equal(status.boundKeyId, undefined)
    assert.equal(status.hasBinding, true)
    assert.deepEqual(JSON.parse(read(config)), expected)
  }
  assert.equal(run('bind', keys[0].id, { port: 5678 }).boundKeyId, keys[0].id)
  assert.deepEqual(JSON.parse(read(config)), { ...expected, keyId: keys[0].id, token: keys[0].token, url: 'http://127.0.0.1:5678/mcp' })
  const other = path.join(path.dirname(config), 'other.json')
  fs.writeFileSync(other, 'unrelated')
  assert.equal(run('uninstall').installed, false)
  assert.equal(run('uninstall').conflict, false)
  assert.equal(fs.existsSync(config), false)
  assert.equal(fs.lstatSync(file, { throwIfNoEntry: false }), undefined)
  assert.equal(fs.lstatSync(alias, { throwIfNoEntry: false }), undefined)
  assert.equal(read(other), 'unrelated')
  assert.ok(fs.existsSync(script))
}

function aliasLifecycle(platform) {
  const { alias, file, config, binDir, run } = fixture(platform)
  fs.mkdirSync(binDir, { recursive: true, mode: 0o700 })
  if (platform === 'win32') {
    fs.writeFileSync(alias, `@echo off\r\n@rem FishBone CLI\r\nsetlocal DisableDelayedExpansion\r\nnode.exe "${legacy.replaceAll('%', '%%')}" %*\r\n`)
  } else fs.symlinkSync(legacy, alias)
  fs.mkdirSync(path.dirname(config), { recursive: true, mode: 0o700 })
  fs.writeFileSync(config, JSON.stringify(expected), { mode: 0o600 })
  const oldAlias = fs.lstatSync(alias)
  assert.equal(run('status').installed, false)
  assert.equal(run('status').aliasInstalled, true)
  assert.equal(fs.existsSync(file), false)
  assert.equal(run('install').boundKeyId, keys[1].id)
  assert.ok(fs.existsSync(file))
  assert.equal(fs.lstatSync(alias).ino, oldAlias.ino)
  assert.equal(read(config), JSON.stringify(expected))
  run('uninstall')
  assert.ok(!fs.existsSync(alias) && !fs.existsSync(file) && !fs.existsSync(config))

  fs.writeFileSync(alias, 'foreign shortcut', { flag: 'wx' })
  const primary = run('install')
  assert.ok(primary.installed && primary.aliasConflict && !primary.aliasInstalled && !primary.conflict)
  assert.equal(run('bind', keys[1].id).boundKeyId, keys[1].id)
  run('uninstall')
  assert.equal(read(alias), 'foreign shortcut')
  assert.ok(!fs.existsSync(file) && !fs.existsSync(config))
}

function conflicts() {
  const replaced = fixture()
  replaced.run('install')
  replaced.run('bind', keys[1].id)
  fs.unlinkSync(replaced.file)
  fs.writeFileSync(replaced.file, 'foreign command')
  assert.equal(replaced.run('install').reason, 'entry-conflict')
  assert.equal(replaced.run('bind', keys[0].id).reason, 'entry-conflict')
  assert.equal(replaced.run('uninstall', undefined, { keys: [] }).conflict, true)
  assert.equal(fs.existsSync(replaced.config), false)
  assert.equal(fs.existsSync(replaced.alias), false)
  assert.equal(read(replaced.file), 'foreign command')

  for (const text of ['token-test-invalid-json', '{}', JSON.stringify({ ...expected, extra: 1 }),
    JSON.stringify({ ...expected, version: 2 }), JSON.stringify({ ...expected, url: 'http://example.com/mcp' })]) {
    const { config, file, run } = fixture()
    run('install')
    fs.mkdirSync(path.dirname(config), { recursive: true, mode: 0o700 })
    fs.writeFileSync(config, text, { mode: 0o600 })
    assert.equal(run('bind', keys[0].id).reason, 'config-conflict')
    assert.equal(run('uninstall').reason, 'config-conflict')
    assert.equal(fs.existsSync(file), false)
    assert.equal(read(config), text)
  }
}

function links() {
  const regular = fixture()
  fs.mkdirSync(regular.binDir, { recursive: true, mode: 0o700 })
  fs.symlinkSync(path.relative(regular.binDir, script), regular.file)
  assert.equal(regular.run('status').installed, true)
  const foreign = fixture()
  fs.mkdirSync(foreign.binDir, { recursive: true, mode: 0o700 })
  const broken = path.join(root, 'missing', 'fb')
  fs.symlinkSync(broken, foreign.file)
  assert.equal(foreign.run('install').reason, 'entry-conflict')
  foreign.run('uninstall')
  assert.equal(fs.readlinkSync(foreign.file), broken)

  const outside = fs.mkdtempSync(path.join(root, 'outside-'))
  const linked = fixture()
  fs.symlinkSync(outside, path.join(linked.home, '.local'))
  assert.equal(linked.run('install').reason, 'entry-conflict')
  const configLink = fixture()
  configLink.run('install')
  fs.symlinkSync(outside, path.join(configLink.home, '.config'))
  assert.equal(configLink.run('bind', keys[1].id).reason, 'config-conflict')
  assert.deepEqual(fs.readdirSync(outside), [])

  const victim = path.join(outside, 'keep')
  fs.writeFileSync(victim, JSON.stringify(expected), { mode: 0o600 })
  for (const link of [fs.symlinkSync, fs.linkSync]) {
    const { config, run } = fixture()
    run('install')
    fs.mkdirSync(path.dirname(config), { recursive: true, mode: 0o700 })
    link(victim, config)
    assert.equal(run('bind', keys[0].id).reason, 'config-conflict')
    assert.equal(run('uninstall').reason, 'config-conflict')
    assert.equal(fs.existsSync(config), true)
    assert.deepEqual(JSON.parse(read(victim)), expected)
  }
  const loose = fixture()
  loose.run('install')
  loose.run('bind', keys[1].id)
  fs.chmodSync(loose.config, 0o644)
  assert.equal(loose.run('bind', keys[0].id).reason, 'config-conflict')
  assert.deepEqual(JSON.parse(read(loose.config)), expected)

  // The opened descriptor and the path still point at the same inode after a parent link swap.
  const raced = fixture()
  raced.run('install')
  raced.run('bind', keys[1].id)
  const dir = path.dirname(raced.config)
  const moved = path.join(raced.home, 'moved')
  assert.equal(path.dirname(raced.home), root)
  const open = fs.openSync
  try {
    fs.openSync = (file, flags, ...args) => {
      const fd = open(file, flags, ...args)
      if (file === raced.config && (flags & fs.constants.O_WRONLY)) {
        fs.renameSync(dir, moved)
        fs.symlinkSync(moved, dir)
      }
      return fd
    }
    assert.equal(raced.run('bind', keys[0].id).reason, 'config-conflict')
  } finally { fs.openSync = open }
  assert.deepEqual(JSON.parse(read(path.join(moved, 'cli.json'))), expected)
}

try {
  senders()
  fs.mkdirSync(path.dirname(script), { recursive: true })
  fs.writeFileSync(script, '#!/usr/bin/env node\n', { mode: 0o755 })
  fs.writeFileSync(legacy, "#!/usr/bin/env node\nrequire('./fishbone')\n", { mode: 0o755 })
  const dormant = fixture()
  for (const [overrides, reason] of [[{ mas: true }, 'mas'], [{ appImage: true }, 'appimage'],
    [{ platform: 'linux', script: '/tmp/.mount_FishBone/bin/fb' }, 'appimage'], [{ script: path.join(root, 'missing') }, 'missing-bundle']]) {
    assert.equal(dormant.run('install', undefined, overrides).reason, reason)
  }
  assert.deepEqual(fs.readdirSync(dormant.home), [])
  lifecycle()
  aliasLifecycle('win32')
  if (!isWin) aliasLifecycle(process.platform)
  conflicts()
  if (!isWin) links()
  const win = fixture('win32')
  assert.equal(win.run('install').installed, true)
  assert.equal(read(win.file), read(win.alias))
  assert.match(read(win.file), /node\.exe "[^"\r\n]+FishBone App \(Test\) %%local%%[^"\r\n]+" %\*/)
  assert.doesNotMatch(read(win.file), /token-test/)
  fs.appendFileSync(win.file, 'rem user edits\r\n')
  assert.equal(win.run('uninstall').reason, 'entry-conflict')
  assert.match(read(win.file), /user edits/)
  console.log(`CLI install (${source ? 'source' : 'dist'}): IPC, lifecycle, binding, permissions, conflicts and platform checks passed`)
} finally {
  assert.equal(path.dirname(root), tmp)
  assert.match(path.basename(root), /^fishbone-cli-install-[\w-]+$/)
  fs.rmSync(root, { recursive: true, force: true })
}
