'use strict'
const assert = require('node:assert/strict')
const fs = require('node:fs')
const os = require('node:os')
const path = require('node:path')
const http = require('node:http')
const { spawn } = require('node:child_process')
const { randomUUID } = require('node:crypto')

const cli = path.resolve(__dirname, '../dist/bin/fishbone')
const alias = path.resolve(__dirname, '../dist/bin/fb')
const temp = fs.realpathSync(os.tmpdir())
const token = randomUUID()
const calls = []
let tools = [], redirect = false
const server = http.createServer(async (req, res) => {
  assert.equal(req.method, 'POST')
  assert.equal(req.url, '/mcp')
  if (redirect) { res.writeHead(307, { Location: '/elsewhere' }); res.end(); return }
  if (req.headers.authorization !== `Bearer ${token}`) { res.writeHead(401); res.end(); return }
  let text = ''
  for await (const chunk of req) text += chunk
  const { id, method, params } = JSON.parse(text)
  let result
  if (method === 'tools/list') {
    const start = Number(params.cursor ?? 0)
    result = { tools: tools.slice(start, start + 1), nextCursor: tools.length > start + 1 ? String(start + 1) : undefined }
  } else {
    assert.equal(method, 'tools/call')
    calls.push(params)
    result = { content: [{ type: 'text', text: JSON.stringify(params.arguments) }] }
  }
  res.writeHead(200, { 'Content-Type': 'application/json' })
  res.end(JSON.stringify({ jsonrpc: '2.0', id, result }))
})

async function main() {
  const home = fs.mkdtempSync(path.join(temp, 'fishbone-cli-catalog-'))
  try {
    await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', resolve) })
    const url = `http://127.0.0.1:${server.address().port}/mcp`
    const env = { HOME: home, USERPROFILE: home, SystemRoot: process.env.SystemRoot, FISHBONE_MCP_URL: url, FISHBONE_MCP_TOKEN: token }
    const run = (args, { error, stdin = '', extra = {}, plain = false, entry = cli } = {}) => new Promise((resolve, reject) => {
      const argv = plain ? args : [...args, '--json']
      const child = spawn(process.execPath, [entry, ...argv], { env: { ...env, ...extra }, cwd: home, timeout: 12000 })
      let stdout = '', stderr = ''
      child.stdout.setEncoding('utf8').on('data', chunk => { stdout += chunk })
      child.stderr.setEncoding('utf8').on('data', chunk => { stderr += chunk })
      child.stdin.end(stdin)
      child.on('error', reject)
      child.on('close', code => {
        try {
          assert.ok(!(stdout + stderr).includes(token), 'token in CLI output')
          assert.equal(code === 0, !error, `${args.join(' ')} ${stderr}`)
          assert.equal(error ? stdout : stderr, '')
          const result = plain ? stdout : JSON.parse(error ? stderr : stdout)
          if (error) assert.equal(result.error.code, error)
          resolve(result)
        } catch (err) { reject(err) }
      })
    })
    const tool = (name, properties, read = true) => ({ name, description: `dynamic ${name}`,
      inputSchema: { type: 'object', properties, additionalProperties: false }, annotations: { readOnlyHint: read } })
    tools = [tool('list_projects', {})]
    for (const entry of [cli, alias]) {
      fs.accessSync(entry, fs.constants.X_OK)
      assert.ok(require('../package.json').build.extraResources.some(row => row.to === `bin/${path.basename(entry)}`))
    }
    for (const args of [['--version'], ['capabilities'], ['source', 'schema']]) {
      assert.deepEqual(await run(args, { entry: alias }), await run(args))
    }
    assert.match(await run(['--help'], { plain: true }), /fishbone.*fb/)
    assert.deepEqual((await run(['capabilities'])).tools.map(t => t.name), ['list_projects'])
    const noEnv = { FISHBONE_MCP_URL: undefined, FISHBONE_MCP_TOKEN: undefined }
    assert.equal((await run(['--help'], { extra: noEnv })).connected, false)
    await run(['capabilities'], { extra: noEnv, error: 'not_bound' })
    const config = path.join(home, '.config', 'fishbone', 'cli.json')
    fs.mkdirSync(path.dirname(config), { recursive: true, mode: 0o700 })
    const binding = { format: 'fishbone-cli', version: 1, url, token, keyId: 'test' }
    fs.writeFileSync(config, JSON.stringify(binding), { flag: 'wx', mode: 0o600 })
    assert.deepEqual(await run(['capabilities'], { extra: noEnv }), await run(['capabilities']))
    await run(['capabilities'], { extra: { FISHBONE_MCP_TOKEN: undefined }, error: 'invalid_config' })
    for (const patch of [{ version: 2 }, { extra: true }, { keyId: '' }, { url: 'http://example.org:80/mcp' }]) {
      fs.writeFileSync(config, JSON.stringify({ ...binding, ...patch }))
      await run(['capabilities'], { extra: noEnv, error: 'invalid_config' })
    }
    await run(['competitor', 'list'], { error: 'unknown_command' })
    // The binary stays identical while the server publishes a previously unknown, paginated tool.
    const competitor = tool('list_competitors', { pageSize: { type: 'integer' }, active: { type: 'boolean' },
      tags: { type: 'array' }, filter: { type: 'object' }, parent: { anyOf: [{ type: 'string' }, { type: 'null' }] } })
    tools.push(competitor)
    assert.match(await run(['--help'], { plain: true }), /competitor list/)
    assert.match(await run(['competitor', 'list', '--help'], { plain: true }), /--page-size/)
    assert.equal((await run(['competitor', 'schema'])).tools.length, 1)
    assert.equal((await run(['schema', 'list_competitors'])).inputSchema.properties.active.type, 'boolean')
    assert.deepEqual(await run(['competitor', 'list', '--page-size', '12', '--active', 'false', '--tags', '["UI"]', '--filter', '{"a":2}', '--parent', 'null']),
      { pageSize: 12, active: false, tags: ['UI'], filter: { a: 2 }, parent: null })
    competitor.inputSchema.properties.region = { type: 'string' }
    competitor._meta = { 'fishbone.dev/cli': [{ path: 'research compare', positional: ['region'] }] }
    assert.deepEqual(await run(['research', 'compare', 'CN']), { region: 'CN' })
    assert.deepEqual(await run(['call', 'list_competitors', '--args', '-'], { stdin: '{"region":"US"}' }), { region: 'US' })
    assert.deepEqual(calls.map(c => c.name), Array(3).fill('list_competitors'))
    await run(['research', 'compare', '--page-size', '1.1'], { error: 'arguments' })
    await run(['research', 'compare', 'CN', '--region', 'JP'], { error: 'arguments' })
    await run(['research', 'compare', '--args', '{"__proto__":{}}'], { error: 'arguments' })
    tools = [tool('create_competitor', { name: { type: 'string' } }, false)]
    await run(['research', 'compare', 'CN'], { error: 'unknown_command' })
    await run(['competitor', 'create', '--name', 'X'], { error: 'confirmation_required' })
    assert.equal(calls.length, 3)
    assert.deepEqual(await run(['competitor', 'create', '--name', 'X', '--yes']), { name: 'X' })
    assert.equal(calls.length, 4)
    await run(['capabilities'], { error: 'http_401', extra: { FISHBONE_MCP_TOKEN: 'invalid-test' } })
    for (const endpoint of ['http://example.org:80/mcp', 'http://127.0.0.1:1234/mcp?other', 'http://127.0.0.1@outside.example:80/mcp']) {
      await run(['capabilities'], { error: 'invalid_endpoint', extra: { FISHBONE_MCP_URL: endpoint } })
    }
    redirect = true
    await run(['capabilities'], { error: 'http_307' })
    console.log('PASS dynamic CLI: additions, retirement, pagination, aliases, typed flags, confirmation, loopback and errors')
  } finally {
    server.close()
    assert.equal(path.dirname(fs.realpathSync(home)), temp)
    fs.rmSync(home, { recursive: true, force: true })
  }
}
main().catch(error => { console.error(error); process.exitCode = 1 })
