// Independent Linux loopback check: node tests/starbay.mjs [path/to/fmm-game]
// Everything, including both OPAQUE registrations, lives in this test's temporary directory.
import assert from 'node:assert/strict'
import { spawn, spawnSync } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import catalog from '../protocol/catalog.json' with { type: 'json' }
import version from '../protocol/version.json' with { type: 'json' }
import { driver } from './support/driver.mjs'

const bin = resolve(process.argv[2] || 'target/release/fmm-game')
const listener = createServer().listen(0, '127.0.0.1')
await once(listener, 'listening')
const { address, port } = listener.address()
await new Promise((done) => listener.close(done))
const origin = 'http://' + address + ':' + port
const { call, login, connect } = driver(origin, origin)
const temp = mkdtempSync(join(tmpdir(), 'fmm-starbay-'))
const env = {
  FMM_BIND: address,
  PORT: String(port),
  FMM_CLIENT_ORIGINS: origin,
  FMM_CAPACITY: '2',
  FMM_DB: join(temp, 'game.sqlite'),
  FMM_BACKUPS: join(temp, 'backups'),
  FMM_LOG_DIR: join(temp, 'logs'),
}
const sockets = new Set()
let server

function register(name) {
  const account = randomBytes(9).toString('hex')
  const password = randomBytes(24).toString('hex')
  const child = spawnSync(bin, ['account', 'add', account, name, '--password-stdin'], {
    env, cwd: temp, input: password + '\n', timeout: 20000, stdio: ['pipe', 'ignore', 'ignore'],
  })
  assert.equal(child.status, 0, 'temporary registration failed')
  return () => login(account, password)
}

async function start() {
  server = spawn(bin, ['serve'], { env, cwd: temp, stdio: 'ignore' })
  await once(server, 'spawn')
  for (let i = 0; i < 150; i++) {
    assert.equal(server.exitCode, null, 'test server exited')
    const probe = await call('/api/login', { method: 'HEAD' }).catch(() => null)
    if (probe) {
      assert.equal(probe.status, 204)
      assert.equal(probe.headers.get('x-fmm-protocol'), version.protocol)
      assert.equal(probe.headers.get('x-fmm-catalog'), version.catalogSha256)
      return
    }
    await delay(40)
  }
  throw Error('test server start timed out')
}

async function stop() {
  for (const ws of sockets) ws.terminate()
  if (server?.pid && server.exitCode === null && server.signalCode === null) {
    const exit = once(server, 'exit')
    server.kill('SIGTERM')
    await exit
  }
}

// Public events are a separate channel from the account's private welcome snapshot.
async function joinWorld(token, expected) {
  const fireworks = []
  let leaked = false
  const client = await connect(token, (m) => {
    if (m.type === 'event' && m.event.type === 'fable') fireworks.push(m.event.id)
    else if (m.type !== 'welcome' && m.type !== 'result' && m.type !== 'positions') {
      const publicHand = m.type === 'event' && m.event.type === 'held'
      const text = JSON.stringify(m)
      leaked ||= /"journey"|"pack"|"slots"/.test(text) || (!publicHand && /"keepsake\w+"/.test(text))
    }
  })
  sockets.add(client.ws)
  client.ws.once('close', () => sockets.delete(client.ws))
  const { profile, peers, scenes } = client.welcome
  assert.equal(client.ws.protocol, version.protocol)
  assert.deepEqual((profile.collection.journey ?? []).toSorted(), expected.toSorted())
  for (const peer of peers) assert(!('profile' in peer || 'collection' in peer || 'journey' in peer || 'pack' in peer))
  for (const zone of Object.keys(catalog.zones)) assert(Array.isArray(scenes[zone]))
  return Object.assign(client, { fireworks, checkPrivacy: () => assert(!leaked, 'private item broadcast') })
}

const move = (client, { x, y, z }) =>
  client.pose({ x, y, z, yaw: 0.56, grounded: true, crouching: false })
const near = (client, spot) => move(client, { ...spot, y: spot.y - 1 })
const sit = (key) => ({ type: 'sit', key })
const find = (id) => ({ type: 'find', category: 'journey', id })
const interact = (zone, target) => ({ type: 'interact', zone, target })
const impact = (target) => ({ type: 'impact', zone: 'ridge', target })
const count = (marks, key) => marks.find((m) => m.key === key)?.count

async function denied(request, reason = '无法执行这个动作') {
  const result = await request
  assert.equal(result.error, reason)
  assert.equal(result.event, undefined)
}

// Verify the sender's receipt and independently decode the other socket's event.
async function share(sender, observer, command, reply = sender.go(command)) {
  const { error, event, at } = await reply
  assert.equal(error, undefined, command.type + ' ' + (command.target ?? command.key ?? ''))
  assert.equal(event.type, command.type)
  const packet = await observer.wait(
    (m) => m.type === 'event' && m.id === sender.welcome.id && m.event.type === command.type,
    'relay ' + command.type
  )
  assert.equal(packet.at, at)
  assert.deepEqual(packet.event, event)
  if (command.target) {
    assert.equal(event.zone, command.zone)
    assert.equal(event.target, command.target)
    assert.equal(event.at, at)
  } else if (command.type !== 'launch') assert.deepEqual(event, command)
  return event
}

async function positions(a, b) {
  // Both signed-cm limits plus real landmarks on the highest and lowest routes.
  for (const [x, y, z] of [
    [-140, 40, 325], [140, -40, -90], [-104.8, 0, 281], [-30, -12, 187], [118, 33.92, 169],
  ]) {
    const packet = b.wait((m) => m.type === 'positions' && m.positions.some(
      (p) => p.id === a.welcome.id && p.pose.x === x && p.pose.z === z
    ), 'map coordinates')
    move(a, { x, y, z })
    const frame = await packet
    assert(!frame.meadow)
    const pose = frame.positions.find((p) => p.id === a.welcome.id).pose
    assert.equal(pose.y, y)
    assert(pose.grounded && !pose.crouching && Math.abs(pose.yaw - 0.56) < 0.0001)
  }
  for (const [zone, target] of [
    ['hill', 'millBreeze'], ['hill', 'hillSky'], ['tide', 'tidePearl'], ['tide', 'skyBell'],
  ]) {
    near(a, catalog.zones[zone].actions[target])
    const { changes } = await share(a, b, interact(zone, target))
    assert.equal(count(changes, target), 1)
  }
}

async function seats(a, b, launch) {
  const first = 'seatRideridgeBumper/0'
  const second = 'seatRideridgeBumper/1'
  move(a, { x: 0, y: 0, z: 0 })
  await denied(a.go(sit(first))) // too far
  for (const client of [a, b]) near(client, catalog.seats[first])
  await denied(a.go(sit('seatRideridgeBumper/999')))
  await share(a, b, sit(first))
  await denied(a.go(launch))
  await denied(b.go(sit(first)), '这个位置已有人坐了')
  await share(b, a, sit(second))
  await share(a, b, { type: 'rise' })
  await share(b, a, { type: 'rise' })
  await share(b, a, sit(first))
  await share(b, a, { type: 'rise' })
  // A real race has no prescribed winner. Only the winning receipt is relayed.
  const racers = [a, b]
  const results = await Promise.all(racers.map((client) => client.go(sit(first))))
  const winner = results.findIndex((r) => r.event)
  assert.notEqual(winner, -1)
  await denied(results[1 - winner], '这个位置已有人坐了')
  await share(racers[winner], racers[1 - winner], sit(first), results[winner])
  await share(racers[winner], racers[1 - winner], { type: 'rise' })
  for (const key of ['seatRidehillSki/0', 'seatRideskyShip/0']) {
    near(b, catalog.seats[key])
    await share(b, a, sit(key))
    await share(b, a, { type: 'rise' })
  }
}

async function prisms(a, b) {
  await denied(b.go(interact('ridge', 'ridgePrism1'))) // too far
  move(b, { ...catalog.zones.ridge.actions.ridgePrism1, y: 15 })
  await denied(b.go(interact('ridge', 'ridgePrism1'))) // directly above the cave
  await denied(a.go(interact('ridge', 'ridgeIllumination')))
  for (const [i, n] of [1, 2, 2, 3, 3, 3].entries()) {
    const [actor, peer] = i % 2 ? [a, b] : [b, a]
    const target = 'ridgePrism' + n
    near(actor, catalog.zones.ridge.actions[target])
    const event = await share(actor, peer, interact('ridge', target))
    assert.equal(event.outcome, i === 5 ? 'win' : 'ok')
    assert.equal(count(event.changes, 'ridgeIllumination'), i === 5 ? 1 : undefined)
  }
  near(b, catalog.zones.ridge.actions.ridgeSummit)
  let event = await share(b, a, interact('ridge', 'ridgeSummit'))
  assert.equal(count(event.changes, 'ridgeIllumination'), 2)
  near(a, catalog.zones.ridge.actions.ridgePrism1)
  await share(a, b, interact('ridge', 'ridgePrism1'))
  event = await share(b, a, interact('ridge', 'ridgeSummit'))
  assert.equal(event.outcome, 'ok')
  assert.equal(count(event.changes, 'ridgeIllumination'), undefined)
}

async function gallery(a, b) {
  const targets = catalog.ridgeBalloons
  assert.equal(targets.length, 5)
  const station = catalog.zones.ridge.actions.ridgeRange
  for (const client of [a, b]) near(client, station)
  await denied(a.go(interact('ridge', targets[0].id)))
  await denied(a.go(impact(targets[0].id)))
  const pos = { x: station.x, y: station.y + 0.5, z: station.z }
  const miss = { item: 'snowball', pos, velocity: { x: 0, y: 0, z: 16.75 }, seed: 1, yaw: 0 }
  await share(b, a, { type: 'launch', flight: miss })
  // Solve for the low arc using the client's throw speed and gravity.
  for (const [i, target] of [...targets, targets[0]].entries()) {
    const x = target.x - pos.x, y = target.y - pos.y, z = target.z - pos.z
    const d2 = x * x + y * y + z * z
    const k = 16.75 ** 2 - 10.6 * y
    const t = Math.sqrt(2 * d2 / (k + Math.sqrt(k * k - 10.6 ** 2 * d2)))
    const velocity = { x: x / t, y: y / t + 5.3 * t, z: z / t }
    const flight = { item: 'snowball', pos, velocity, seed: 0, yaw: 0 }
    const shot = await share(a, b, { type: 'launch', flight })
    assert.deepEqual(shot.flight.velocity, velocity)
    await delay(Math.max(t * 1000, 300) + 35)
    if (!i) {
      await denied(b.go(impact(target.id))) // an unrelated recent throw grants no hit
      await denied(a.go(impact(targets[1].id))) // nor can the shooter redirect it
    }
    const event = await share(a, b, impact(target.id))
    assert.equal(event.outcome, i === 5 ? 'repeat' : i === 4 ? 'win' : 'hit')
    assert.equal(count(event.changes, 'ridgePerfect'), i === 4 ? 1 : undefined)
    await denied(a.go(impact(target.id))) // consumed once
  }
  const reset = await share(b, a, interact('ridge', 'ridgeRange'))
  for (const key of [...targets.map((t) => t.id), 'ridgePerfect']) {
    assert.equal(count(reset.changes, key), null)
  }
}

const prizes = catalog.collectibles.journey.filter((id) => /^keepsake[A-Za-z]+3$/.test(id))
const stage = { x: 84, y: 0, z: 93.3 }
const firework = {
  type: 'fable', id: prizes[0], center: { ...stage, y: 31 }, yaw: Math.PI, pitch: -Math.PI / 2, size: 9,
}

async function discoveries(a, b) {
  assert.equal(prizes.length, 7)
  for (const client of [a, b]) move(client, stage)
  await denied(b.go(firework))
  await denied(a.request(find('keepsakeHare4')))
  await denied(a.request({ ...find(prizes[0]), category: 'pieces' }))
  for (const id of [...prizes, prizes[0], 'keepsakeHare1']) {
    const receipt = await a.request(find(id))
    assert.equal(receipt.error, undefined)
    assert(!receipt.pending && !receipt.event)
  }
  for (const patch of [
    { id: 'keepsakeHare1' }, { center: { ...stage, y: 31.001 } }, { center: { ...stage, y: 0.999 } },
    { yaw: Math.PI + 0.001 }, { pitch: -Math.PI / 2 - 0.001 }, { size: 0.999 }, { size: 9.001 },
  ]) await denied(a.go({ ...firework, ...patch }))
  for (const p of [{ x: -100, y: 0, z: 281 }, { x: -30, y: -12, z: 187 }]) {
    move(a, p)
    await denied(a.go({ ...firework, center: { ...p, y: 7 } }))
  }
  move(a, stage)
  await share(a, b, firework)
  await denied(a.go(firework), '纪念烟花每 1.8 秒可放一次')
  await denied(b.go(firework))
}

function layout(selected, hand, last) {
  const slots = Array(99).fill(null)
  slots[selected] = hand
  slots[98] = last
  return { slots, selected }
}
const packA = layout(8, prizes[0], 'camera')
const packB = layout(0, 'camera', 'sparkler')
const save = (p, pack) => p.request({ type: 'pack', ...pack })
async function layouts(a, b) {
  for (const p of [a, b]) assert.equal(p.welcome.profile.pack, null)
  const hand = { type: 'held', item: prizes[0] }
  await denied(b.go(hand))
  await share(a, b, hand)
  await share(a, b, { type: 'held', item: null })
  for (const bad of [
    { ...packB, selected: -1 }, { ...packB, selected: 9 },
    { ...packB, slots: packB.slots.slice(1) }, { ...packB, slots: [...packB.slots, null] },
    layout(0, 'camera', 'camera'), layout(0, 'keepsakeFake1', 'camera'),
  ]) {
    const receipt=await save(b, bad)
    assert(receipt.error && !receipt.retryMs && !receipt.event)
  }
  for(const item of [prizes[0], 'craft.hare','bookTaken','parade','helium','shell','moonbell']) {
    const receipt=await save(b, layout(0, item, 'camera'))
    assert(receipt.error && receipt.retryMs > 0 && !receipt.event)
    await denied(b.go({type:'held',item}))
  }
  for (const receipt of await Promise.all([save(a,packA),save(b,packB)])) {
    assert(!receipt.error && !receipt.event && !receipt.pack && !receipt.pending)
  }
  // A retry after a missing acknowledgement is idempotent and needs no more writes.
  for (let i=0;i<5;i++) assert(!(await save(a,packA)).error)
  b.checkPrivacy()
}

try {
  const loginA = register('旅人甲')
  const loginB = register('旅人乙')
  await start()
  const token = await loginA()
  let a = await joinWorld(token, [])
  const b = await joinWorld(await loginB(), [])
  assert.equal(b.welcome.peers.length, 1)
  assert.equal(b.welcome.peers[0].id, a.welcome.id)
  await positions(a, b)
  await discoveries(a, b)
  await delay(1050) // ordinary command budget is 32 messages per second
  await layouts(a,b)
  await delay(1050)
  await seats(a, b, firework)
  await prisms(a, b)
  await gallery(a, b)

  // Leaving a ride by disconnect must free the same slot for someone else.
  const wheel = 'seatRideridgeWheel/0'
  for (const client of [a, b]) near(client, catalog.seats[wheel])
  await share(a, b, sit(wheel))
  await a.close()
  await b.wait((m) => m.type === 'leave' && m.id === a.welcome.id)
  assert.deepEqual((await b.go(sit(wheel))).event, sit(wheel))
  const collected = [...prizes, 'keepsakeHare1']
  a = await joinWorld(token, collected)
  assert.equal(a.welcome.peers[0].seat, wheel)
  assert.deepEqual(a.welcome.profile.pack, packA)
  const { ridge } = a.welcome.scenes
  assert.equal(count(ridge, 'ridgeIllumination'), 2)
  assert.equal(count(ridge, 'ridgeRange'), 1)
  assert.equal(count(ridge, 'ridgePerfect'), undefined)
  await share(b, a, { type: 'rise' })

  for (const client of [a, b]) move(client, stage)
  for (const [i, id] of prizes.slice(1).entries()) {
    if (i) await delay(1850)
    await share(a, b, { ...firework, id, size: 1, pitch: Math.PI / 2, yaw: -Math.PI })
  }
  assert.deepEqual(b.fireworks, prizes)
  await denied(b.go(firework))
  b.checkPrivacy()
  // One millimetre past the legal z boundary must close the offending socket only.
  const closed = once(a.ws, 'close', { signal: AbortSignal.timeout(6000) })
  move(a, { x: 0, y: 0, z: 325.001 })
  assert.equal((await closed)[0], 4009)
  await b.wait((m) => m.type === 'leave' && m.id === a.welcome.id)
  assert.equal((await b.request(find('keepsakeKite1'))).error, undefined)
  await b.close()
  await stop()

  // A fresh process must recover each account's exact collection from disk.
  await start()
  const restoredA = await joinWorld(await loginA(), collected)
  const restoredB = await joinWorld(await loginB(), ['keepsakeKite1'])
  assert.deepEqual(restoredA.welcome.profile.pack, packA)
  assert.deepEqual(restoredB.welcome.profile.pack, packB)
  move(restoredB, stage)
  await denied(restoredB.go(firework))
  await Promise.all([restoredA.close(), restoredB.close()])
  console.log('Starbay loopback passed: map bounds, seats, prisms, balloons, fireworks, private packs and held permissions')
} finally {
  await stop()
  rmSync(temp, { recursive: true, force: true })
}
