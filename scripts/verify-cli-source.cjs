'use strict'

// Default: verify the shipped entrypoint. --source: run the same cases without a build.
const assert = require('node:assert/strict')
const { spawnSync } = require('node:child_process')
const { existsSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } = require('node:fs')
const { tmpdir } = require('node:os')
const { join, resolve } = require('node:path')

function loadSource() {
  const ts = require('typescript')
  const previous = require.extensions['.ts']
  try {
    require.extensions['.ts'] = (module, filename) => {
      const compilerOptions = { target: ts.ScriptTarget.ES2022, module: ts.ModuleKind.CommonJS, esModuleInterop: true }
      module._compile(ts.transpileModule(readFileSync(filename, 'utf8'), { compilerOptions }).outputText, filename)
    }
    return require('../src/cli/source.ts').runSource
  } finally {
    if (previous) require.extensions['.ts'] = previous
    else delete require.extensions['.ts']
  }
}

const runSource = process.argv.includes('--source') ? loadSource() : null
const cli = resolve(__dirname, '../dist/bin/fb')
const prefix = join(realpathSync(tmpdir()), 'fb-source-')
const dir = mkdtempSync(prefix)
const file = name => join(dir, name)
const read = name => JSON.parse(readFileSync(file(name), 'utf8'))
const write = (name, value) => {
  writeFileSync(file(name), Buffer.isBuffer(value) || typeof value === 'string' ? value : JSON.stringify(value), { flag: 'wx' })
  return file(name)
}

async function run(...args) {
  if (runSource) return runSource(args)
  const result = spawnSync(process.execPath, [cli, 'source', ...args, '--json'], {
    cwd: dir, encoding: 'utf8', timeout: 10000,
    env: { HOME: dir, USERPROFILE: dir, APPDATA: dir, LOCALAPPDATA: dir, XDG_CONFIG_HOME: dir, SystemRoot: process.env.SystemRoot },
  })
  assert.ifError(result.error)
  assert.equal(result.signal, null)
  if (result.status !== 0) {
    assert.equal(result.stdout, '')
    assert.ok(JSON.parse(result.stderr), 'failure should be JSON on stderr')
    throw new Error(result.stderr)
  }
  return JSON.parse(result.stdout)
}

async function verify() {
  const help = await run('init', file('never.json'), '--help')
  assert.match(JSON.stringify(help), /--json/)
  assert.equal(existsSync(file('never.json')), false)
  const info = await run('schema')
  assert.equal(info.format, 'fishbone-source')
  assert.equal(info.schemaVersion, 1)
  assert.equal(info.maxBytes, 2 * 1024 * 1024)
  assert.deepEqual(info.schema.required, ['format', 'schemaVersion', 'rule'])
  assert.deepEqual(info.schema.definitions.rule.required, ['id', 'name', 'type', 'domain'])
  for (const template of ['api', 'browser', 'link']) {
    const example = write(`example-${template}.fbs`, info.examples[template])
    assert.equal((await run('validate', example)).mode, template)
    const path = file(`${template}.fbs`)
    await run('init', path, '--template', template)
    assert.equal(read(`${template}.fbs`).format, info.format)
    assert.equal((await run('test', path)).mode, template)
  }

  const draft = file('demo source.json'), packed = file('demo.fbs'), unpacked = file('editable.json')
  await run('init', draft, '--id', 'demo', '--domain', 'example.org', '--name', 'Demo', '--type', 'post')
  const rule = read('demo source.json')
  assert.equal(rule.id, 'demo')
  const report = await run('test', draft, '--url', 'https://example.org/item/demo?extra=PRIVATE_SAMPLE')
  assert.equal(report.valid && report.offline && report.sampleOnly, true)
  assert.equal(report.network, false)
  assert.ok(report.fields.some(field => field.key === 'title' && field.type === 'string'))
  assert.doesNotMatch(JSON.stringify(report), /PRIVATE_SAMPLE|示例内容/)
  await assert.rejects(run('test', draft, '--url', 'https://example.org/item/different'), /示例响应/)
  await run('pack', draft, '-o', packed)
  const summary = await run('inspect', packed)
  assert.deepEqual(summary.targets, ['example.org'])
  assert.equal(summary.name, 'Demo')
  assert.equal(summary.type, 'post')
  await run('unpack', packed, '--out', unpacked)
  assert.deepEqual(read('editable.json'), read('demo.fbs').rule)
  await run('pack', unpacked, file('repacked.fbs'))
  assert.deepEqual(read('repacked.fbs'), read('demo.fbs'))
  await assert.rejects(run('init', draft), /已存在/)
  await assert.rejects(run('pack', draft, packed), /已存在/)
  await assert.rejects(run('unpack', packed, draft), /已存在/)
  assert.deepEqual(read('demo source.json'), rule)

  const parsed = write('parser.json', { ...rule, map: {}, sample: undefined,
    parser: { root: '$', fields: [{ key: 'title', path: 'title', type: 'string' }], sample: { title: 'PRIVATE_SAMPLE' } } })
  assert.doesNotMatch(JSON.stringify(await run('test', parsed)), /PRIVATE_SAMPLE/)
  const badSample = write('bad-sample.json', { ...rule, sample: {} })
  await assert.rejects(run('validate', badSample), /样例|标题/)
  await assert.rejects(run('pack', badSample, file('never.fbs')), /样例|标题/)
  const badHeader = write('bad-header.json', { ...rule, request: { path: '/item/{id}', headers: { Authorization: 'PRIVATE_SAMPLE' } } })
  const badSelector = write('bad-selector.json', { ...info.examples.browser.rule, browser: { version: 1, item: 'input', link: 'a' } })
  await assert.rejects(run('pack', badHeader, file('never.fbs')), error => /凭据/.test(error.message) && !error.message.includes('PRIVATE_SAMPLE'))
  await assert.rejects(run('validate', badSelector), /选择器/)
  await assert.rejects(run('init', file('never.fbs'), '--unknown'), /用法/)
  assert.equal(existsSync(file('never.fbs')), false)
  await assert.rejects(run('inspect', write('future.fbs', { ...info.examples.api, schemaVersion: 2 })), /fishbone-source/)
  await assert.rejects(run('inspect', write('malformed.json', '{')), /JSON/)
  await assert.rejects(run('inspect', write('invalid.json', Buffer.from([255]))), /UTF-8/)
  const bom = '\uFEFF' + JSON.stringify(rule)
  const exact = bom + ' '.repeat(info.maxBytes - Buffer.byteLength(bom))
  assert.equal((await run('validate', write('exact.json', exact))).valid, true)
  await assert.rejects(run('validate', write('large.json', exact + ' ')), /2 MiB/)
  console.log(`PASS fb source (${runSource ? 'in-memory' : 'CLI'}): schema, templates, offline samples, round-trip, no overwrite, privacy and size limits`)
}

verify().finally(() => {
  assert.ok(dir.startsWith(prefix) && dir.length > prefix.length && realpathSync(dir) === dir)
  rmSync(dir, { recursive: true })
}).catch(error => { console.error(error); process.exitCode = 1 })
