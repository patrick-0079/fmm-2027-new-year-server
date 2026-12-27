import assert from 'node:assert/strict'
import { setTimeout as delay } from 'node:timers/promises'
import benches from '../protocol/fixtures/world/meadow-benches.json' with { type: 'json' }

// Check both ends of each bench, including the event a nearby player receives.
async function landmarkSeats(a, b) {
  const sit = (key) => ({ type: 'sit', key })
  assert((await a.go(sit(benches[0].key))).error, 'a town player cannot reserve a meadow seat')
  for (const player of [a, b]) {
    player.pose({ x: 7, y: 0, z: 11, yaw: 0, grounded: true, crouching: false }, true)
    assert((await player.wait((m) => m.type === 'zone')).meadow)
  }
  assert((await a.go(sit(benches[0].key))).error, 'out of reach from camp')
  const relay = async (who, peer, action) => {
    const receipt = await who.go(action)
    assert.equal(receipt.error, undefined, action.key)
    assert.deepEqual(receipt.event, action)
    const seen = await peer.wait(
      (m) => m.type === 'event' && m.id === who.welcome.id && m.at === receipt.at && m.event.type === action.type
    )
    assert.deepEqual(seen.event, action)
  }
  for (let i = 0; i < benches.length; i += 2) {
    const [{ key: left, ...first }, { key: right, ...second }] = benches.slice(i, i + 2)
    a.pose({ ...first, grounded: true, crouching: false }, true)
    b.pose({ ...second, grounded: true, crouching: false }, true)
    await delay(120)
    await relay(a, b, sit(left))
    assert.equal((await b.go(sit(left))).error, '这个位置已有人坐了')
    await relay(b, a, sit(right))
    await relay(a, b, { type: 'rise' })
    await relay(b, a, { type: 'rise' })
  }
}

// Run only against the isolated, restored test database from session.mjs.
export async function meadowChecks({ login, connect }, password) {
  const token = await login('test_extra', password)
  const closed = await connect(token)
  const origin = { x: 618000002.125, y: 1, z: -315000002.75, yaw: 0, crouching: false, grounded: true }
  const loc = (d) => ({ ...origin, x: origin.x + d })
  closed.pose(origin, true)
  assert.equal(await closed.closed, 4009, 'a player without all bell pieces cannot enter')
  const log = []
  const a = await connect(token, (m) => log.push(m))
  const b = await connect(await login('test_host', password))
  assert.equal(a.welcome.meadowSeed, b.welcome.meadowSeed)
  assert.equal(a.welcome.meadowSeed, 123456)
  for (const id of ['ribbon', 'silver', 'stone']) {
    for (const user of [a, b]) assert(!(await user.request({ type: 'find', category: 'pieces', id })).error)
  }
  const custom = structuredClone(b.welcome.profile.dress)
  custom.look.designs.top = { base: 0, thread: 4, pattern: 'check', pixels: { 0: 0, 255: 0xffffff } }
  assert(!(await b.go({ type: 'dress', dress: custom })).error)
  const report = await a.wait((m) => m.type === 'event' && m.event.type === 'dress')
  const fetchArt = () => a.send({ type: 'art', wants: [[b.welcome.id, report.art]] })
  a.pose(origin, true)
  const first = await a.wait((m) => m.type === 'zone')
  assert(first.meadow)
  assert.equal(first.peers.length, 0)
  await b.wait((m) => m.type === 'leave' && m.id === a.welcome.id)
  log.length = 0
  fetchArt()
  const wave = () => b.go({ type: 'gesture', kind: 'wave' })
  const snowball = (pos) =>
    b.go({
      type: 'launch',
      flight: {
        item: 'snowball',
        pos: { x: pos.x + 0.125, y: pos.y + 1.08, z: pos.z },
        velocity: { x: 7.56, y: 8.2, z: -2.455 },
        yaw: 0.789,
        seed: 3,
      },
    })
  await wave()
  b.pose(loc(61), true)
  assert((await b.wait((m) => m.type === 'zone')).meadow)
  await delay(260)
  assert(!log.some((m) => m.type === 'join' || m.type === 'event' || m.type === 'positions'))
  assert(!log.some((m) => m.type === 'picture'), 'hidden actors must not return textures')
  b.pose(loc(60), true)
  const near = await a.wait((m) => m.type === 'join' && m.peer.id === b.welcome.id && m.peer.pose)
  assert.equal(near.peer.pose.x, origin.x + 60)
  assert.deepEqual(near.peer.art, report.art)
  a.send({ type: 'art', wants: [[b.welcome.id, report.art.map((v) => v + 1)]] })
  await delay(60)
  assert(!log.some((m) => m.type === 'picture'), 'stale versions cannot fetch other artwork')
  fetchArt()
  assert.equal((await a.wait((m) => m.type === 'picture')).blocks[0].length, 9)
  await b.wait((m) => m.type === 'join' && m.peer.id === a.welcome.id && m.peer.pose)
  const watch = async (x) =>
    a.wait(
      (m) =>
        m.type === 'positions' &&
        m.meadow &&
        m.positions.some((i) => i.id === b.welcome.id && Math.abs(i.pose.x - origin.x - x) < 0.01)
    )
  await watch(60)
  b.pose({ ...loc(75), yaw: -2.75, crouching: true }, true)
  const next = await watch(75)
  assert(next.positions[0].pose.crouching)
  assert(Math.abs(next.positions[0].pose.yaw + 2.75) < 0.001)
  assert(!(await wave()).error)
  await a.wait((m) => m.type === 'event' && m.event.kind === 'wave')
  // A player present at the 75 m hysteresis boundary sees the same flight.
  const atEdge = await snowball(loc(75))
  assert(!atEdge.error)
  const seen = await a.wait((m) => m.type === 'event' && m.event.flight?.item === 'snowball')
  assert.deepEqual(seen.event, atEdge.event)
  assert.equal(seen.at, atEdge.at)
  b.pose(loc(75.01), true)
  await a.wait((m) => m.type === 'leave' && m.id === b.welcome.id)
  log.length = 0
  fetchArt()
  b.pose(loc(69), true)
  await wave()
  await delay(260)
  assert(!log.some((m) => ['join', 'event', 'positions'].includes(m.type)))
  assert(!log.some((m) => m.type === 'picture'), 'leaving the AOI invalidates art requests')
  // Moving back to 69 m after an exit is still outside the avatar AOI.
  // Only fireworks may reach that far until this player re-enters at 60 m.
  assert(!(await snowball(loc(69))).error)
  await delay(70)
  assert(!log.some((m) => ['join', 'event', 'volley'].includes(m.type)))
  const fire = (d) =>
    b.go({
      type: 'launch',
      flight: {
        item: 'sakura',
        pos: { x: origin.x + d, y: 1, z: origin.z },
        velocity: { x: 0, y: 0, z: 0 },
        yaw: 0.5,
        seed: 1,
      },
    })
  b.pose(loc(150), true)
  const accepted = await fire(150)
  assert.equal(accepted.spent, undefined)
  const far = await a.wait((m) => m.type === 'event' && m.event.type === 'launch')
  assert.deepEqual(far.event, accepted.event)
  assert(!log.some((m) => m.type === 'join'))
  log.length = 0
  await delay(2030)
  b.pose(loc(150.01), true)
  assert(!(await fire(150.01)).error)
  await delay(200)
  assert(!log.some((m) => m.type === 'event' || m.type === 'positions'))
  b.pose(loc(1), true)
  await a.wait((m) => m.type === 'join' && m.peer.id === b.welcome.id && m.peer.pose?.x === origin.x + 1)
  await watch(1)
  const camp = { ...origin, x: 7, y: 0, z: 11 }
  a.pose(camp, true)
  b.pose(camp, true)
  await delay(200)
  assert(!(await a.go({ type: 'sit', key: 'benchcamp/0' })).error)
  assert((await b.go({ type: 'sit', key: 'benchcamp/0' })).error)
  assert(!(await b.go({ type: 'sit', key: 'benchcamp/1' })).error)
  assert(!(await a.go({ type: 'rise' })).error)
  assert(!(await b.go({ type: 'rise' })).error)
  const yard = { ...origin, x: 1, y: 0, z: 2 }
  b.pose(yard)
  assert(!(await b.wait((m) => m.type === 'zone')).meadow)
  assert((await b.go({ type: 'use', item: 'sparkler' })).error.includes('普通烟花'))
  log.length = 0
  assert(!(await snowball(yard)).error)
  await delay(60)
  assert(!log.some((m) => m.type === 'event' || m.type === 'volley'), 'town projectile leaked to meadow')
  await a.wait((m) => m.type === 'leave' && m.id === b.welcome.id)
  a.pose(yard)
  const back = await a.wait((m) => m.type === 'zone')
  assert(!back.meadow && back.peers.length === 1 && back.peers[0].id === b.welcome.id)
  await delay(260)
  const yardShot = await snowball(yard)
  assert(!yardShot.error)
  const received = await a.wait((m) => m.type === 'event' && m.event.flight?.item === 'snowball')
  assert.equal(received.at, yardShot.at)
  assert.deepEqual(received.event, yardShot.event)
  await landmarkSeats(a, b)
  await a.close()
  await b.close()
  console.log(
    'OK meadow seed, unlock, wide coordinates, 60/75m hysteresis, 150m fireworks, cross-map cooldown and return'
  )
}
