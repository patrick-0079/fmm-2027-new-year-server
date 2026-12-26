import { readFileSync } from 'node:fs'
import { createHash } from 'node:crypto'
import assert from 'node:assert/strict'
import version from '../protocol/version.json' with { type: 'json' }

const read = (name) => readFileSync(new URL('../' + name, import.meta.url))
const digest = (name) => createHash('sha256').update(read(name)).digest('hex')
const config = JSON.parse(read('protocol/catalog.json'))
assert(read('protocol/catalog.json').equals(read('catalog.json')), 'catalog.json 与协议副本不一致')
assert.equal(digest('protocol/catalog.json'), version.catalogSha256)
assert.equal(digest('protocol/fixtures/snow/rink.json'), version.rinkSha256)
assert.equal(new Set(config.supplies).size, config.supplies.length)
assert(config.supplies.length <= 255 && config.supplies.length > 0)
assert.equal(config.pixels, 256)
// Multiplayer-only rewards must survive a catalog refresh from the base game.
assert.deepEqual(Object.keys(config.outfits), config.suits)
for (const key of ['cow', 'tide']) {
  assert.ok(config.suits.includes(key), '缺少联机套装 ' + key)
  for (const part of ['head', 'top', 'bottom', 'shoes', 'back'])
    assert.ok(config.parts[part].includes(key), '缺少服饰部件 ' + key + '/' + part)
}
console.log(version.protocol, config.supplies.length, 'items')
