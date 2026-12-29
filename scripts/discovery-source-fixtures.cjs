'use strict'

const assert = require('node:assert/strict')
const { readFileSync } = require('node:fs')
const path = require('node:path')

const files = { github: 'github.fbs', play: 'google-play.fbs', red: 'xiaohongshu.fbs', twitter: 'x.fbs' }

// Inject the loader so tests of src, dist and alternate build directories never mix modules.
module.exports = function sourceFixtures(importDiscoveryRule) {
  function read(id) {
    assert.ok(Object.hasOwn(files, id), `Unknown external source: ${id}`)
    return readFileSync(path.join(__dirname, '..', 'sources', files[id]), 'utf8')
  }

  function load(id, rules = []) {
    const rule = importDiscoveryRule(read(id), rules)
    assert.equal(rule.id, id, `${files[id]} must keep its historical source ID`)
    return rule
  }

  async function install(service, id) {
    const rule = load(id, service.state().rules)
    const next = await service.mutate({ type: 'saveRule', rule })
    assert.ok(next.rules.some(row => row.id === id && row.enabled), `${files[id]} was not enabled`)
    return rule
  }

  return { read, load, install, all: () => Object.keys(files).map(id => load(id)) }
}
