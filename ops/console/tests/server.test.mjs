import { test } from 'node:test'
import assert from 'node:assert/strict'
import { randomUUID, createHash } from 'node:crypto'
import { existsSync, readFileSync, readdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { setTimeout as sleep } from 'node:timers/promises'
import { fixture, fakeSsh } from './fixture.mjs'
import { History, settings, merge } from '../server/history.mjs'
import { Session, sshArgs, directTarget } from '../server/ssh.mjs'
import { download } from '../server/download.mjs'
import { start } from '../server/web.mjs'

const alias = 'example-lab'
const prefs = { profiles: [alias], interval: 10, notifications: false, background: true }

async function client(app) {
  const { origin } = app
  const ticket = new URL(app.launchUrl()).hash.slice('#launch='.length)
  const headers = {
    origin,
    'content-type': 'application/json',
    'x-fmm-session': ticket,
    'x-fmm-panel': randomUUID(),
  }
  async function call(op, args = {}, extra = {}, signal) {
    return fetch(origin + '/api/' + op, {
      method: 'POST',
      headers: { ...headers, ...extra },
      body: JSON.stringify(args),
      signal,
    })
  }
  // The restart test reuses a port. Do not pool a socket from the previous process.
  const auth = await call('authorize', {}, { connection: 'close' })
  assert.equal(auth.status, 200)
  assert.equal((await call('authorize', {}, { connection: 'close' })).status, 403)
  headers['x-fmm-session'] = (await auth.json()).result
  return call
}

test('loopback authorization, exclusive stream, blocked writes and cleanup', async (t) => {
  const app = await fixture()
  t.after(async () => {
    await app.close()
  })
  const call = await client(app)
  const root = await fetch(app.origin)
  assert.equal(root.status, 200)
  assert.match(root.headers.get('content-security-policy'), /frame-ancestors 'none'/)
  assert.doesNotMatch(await root.text(), /#(?:access|launch)=/)
  assert(!readdirSync(app.folder).some((file) => file.endsWith('.html')))
  for (const path of [
    'monitor.sqlite',
    'open.html',
    'server/web.mjs',
    'assets/%2e%2e%2fopen.html',
    'api/request',
    'downloads/test.sqlite',
    '.vite/manifest.json',
  ]) {
    const res = await fetch(app.origin + '/' + path)
    assert.equal(res.status, 404)
    await res.text()
  }
  for (const h of [
    { 'x-fmm-session': '' },
    { 'x-fmm-session': 'b'.repeat(43) },
    { origin: 'https://example.invalid' },
    { origin: 'null' },
    { 'x-forwarded-host': 'example.invalid' },
    { 'x-forwarded-for': '127.0.0.1' },
    { 'x-fmm-panel': '' },
  ]) {
    const res = await call('events', {}, h)
    assert.equal(res.status, 403)
    assert.equal(res.headers.get('access-control-allow-origin'), null)
    await res.text()
  }
  assert.equal((await call('settings')).status, 409)
  const c = new AbortController()
  const stream = await call('events', {}, {}, c.signal)
  assert.equal(stream.status, 200)
  assert.match(stream.headers.get('content-type'), /ndjson/)
  const reader = stream.body.pipeThrough(new TextDecoderStream()).getReader()
  assert.match((await reader.read()).value, /"event":"settings"/)
  const other = await client(app)
  assert.equal((await other('events')).status, 409)
  assert.equal((await other('settings')).status, 409)
  assert.equal((await other('shutdown', { confirm: true })).status, 409)
  assert.equal((await call('shutdown')).status, 400)
  assert.equal((await call('save_settings', { settings: prefs })).status, 200)
  assert.equal((await call('save_settings', { settings: { ...prefs, profiles: ['-invalid'] } })).status, 400)
  assert.equal((await call('connect', { alias: 'other' })).status, 400)
  assert.equal((await call('connect', { alias })).status, 200)
  assert.equal((await call('shutdown', { confirm: true })).status, 400)
  assert.equal((await call('connect', { alias })).status, 400)
  const request = (op, args = {}, name = alias) => call('request', { op, args, alias: name })
  for (const op of ['kick', 'account', 'exec', 'backup.read', 'subscribe', 'unknown']) {
    assert.equal((await request(op, { confirm: true })).status, 400)
  }
  assert.equal((await request('overview', {}, 'stale')).status, 400)
  assert.equal((await call('unlock', { enabled: true })).status, 200)
  assert.equal((await request('controls', { login: false })).status, 400)
  assert.equal((await request('controls', { login: false, confirm: true })).status, 200)
  assert.equal((await call('activity', { hidden: true, idle: false })).status, 200)
  assert.equal((await call('unlock', { enabled: true })).status, 400)
  assert.equal((await request('controls', { login: true, confirm: true })).status, 400)
  assert.equal((await call('activity', { hidden: false, idle: true })).status, 200)
  assert.deepEqual(
    app.requests.map((r) => r.op),
    ['overview', 'subscribe', 'controls', 'subscribe', 'subscribe']
  )
  assert.deepEqual(
    app.requests.filter((r) => r.op === 'subscribe').map((r) => r.args.interval),
    [10, 60, 120]
  )
  assert.equal(app.children.length, 1)
  c.abort()
  await reader.cancel().catch(() => {})
  for (let i = 0; i < 50 && !app.children[0].killed; i++) await sleep(20)
  assert(app.children[0].killed)
  assert.equal((await call('settings')).status, 409)
})

test('fresh session, file isolation and untrusted argument rejection', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'web-pair-'))
  let app
  try {
    app = await start({ port: 0, folder })
    const port = +new URL(app.origin).port
    const stale = await client(app)
    await app.close()
    app = undefined
    assert(!readdirSync(folder).some((file) => file.endsWith('.html')))
    app = await start({ port, folder })
    assert.equal((await stale('events')).status, 403)
  } finally {
    await app?.close()
    rmSync(folder, { force: true, recursive: true })
  }
  await assert.rejects(start({ port: 0, folder: process.cwd() }))
  for (const v of ['', '-V', 'a@b', 'a b', '%name', 'x\n', '../bad', 'a'.repeat(64)]) {
    assert.throws(() => settings({ ...prefs, profiles: [v] }))
    assert.throws(() => sshArgs(v))
  }
  assert.throws(() => sshArgs(alias, './config'))
  assert.throws(() => settings({ ...prefs, interval: 1 }))
  assert.throws(() => settings({ ...prefs, profiles: [alias, alias] }))
  const args = sshArgs(alias)
  assert.deepEqual(args.slice(-3), ['--', alias, '/usr/local/libexec/fmm-ops --console'])
  for (const option of [
    'BatchMode=yes',
    'StrictHostKeyChecking=yes',
    'PasswordAuthentication=no',
    'ForwardAgent=no',
    'ClearAllForwardings=yes',
    'PermitLocalCommand=no',
  ])
    assert(args.includes('-o' + option))
})

test('direct SSH uses literal arguments, local keys and strict host checks', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'ops-key-'))
  t.after(() => rmSync(folder, { force: true, recursive: true }))
  const keyPath = join(folder, '测试 key')
  const config = join(folder, 'dedicated.config')
  writeFileSync(keyPath, 'synthetic placeholder')
  writeFileSync(
    config,
    [
      'Host lab',
      ' HostName host.invalid',
      ' Port 2345',
      ' User operator',
      ' IdentityFile "' + keyPath + '"',
    ].join('\n')
  )
  const target = { host: 'host.invalid', port: 2345, keyPath }
  const args = sshArgs(alias, config, target)
  assert.equal(args[args.indexOf('-F') + 1], 'none')
  assert.equal(args[args.indexOf('-i') + 1], keyPath)
  assert.equal(args[args.indexOf('-p') + 1], '2345')
  assert.equal(args[args.indexOf('-l') + 1], 'operator')
  assert(args.includes('-oIdentitiesOnly=yes') && args.includes('-oStrictHostKeyChecking=yes'))
  assert.deepEqual(args.slice(-3), ['--', target.host, '/usr/local/libexec/fmm-ops --console'])
  assert(!sshArgs(alias, config, { ...target, port: 22 }).includes('-l'))
  assert(!sshArgs(alias, config, { ...target, host: '127.0.0.1' }).includes('-l'))
  assert(!sshArgs(alias, config, { ...target, keyPath: config }).includes('-l'))
  const ipv6 = sshArgs(alias, config, { ...target, host: '[2001:db8::12]', user: 'viewer' })
  assert.equal(ipv6.at(-2), '2001:db8::12')
  assert.equal(ipv6[ipv6.indexOf('-l') + 1], 'viewer')
  for (const host of [
    '',
    '-V',
    'host\nname',
    'user@example.invalid',
    'https://example.invalid',
    'a b',
    'h:22',
    '1.2.3.456',
  ])
    assert.throws(() => directTarget({ ...target, host }))
  for (const port of [0, -1, 65536, 1.2, '22', null]) assert.throws(() => directTarget({ ...target, port }))
  for (const user of ['-o', 'x y', 'user@host', 'name\n'])
    assert.throws(() => directTarget({ ...target, user }))
  for (const path of [
    'key',
    '-----BEGIN PRIVATE KEY-----',
    folder,
    keyPath + '%h',
    keyPath + '\0',
    keyPath + '.gone',
  ])
    assert.throws(() => directTarget({ ...target, keyPath: path }))
})

test('saved targets survive restart, stay private and are removed with their default', async (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'ops-profiles-'))
  const keyPath = join(folder, 'fake identity')
  writeFileSync(keyPath, 'synthetic-file-contents')
  const target = { host: 'server.invalid', port: 12345, keyPath, user: 'viewer' }
  const save = { alias: 'server-1', target, edit: false, automatic: true }
  const ssh = fakeSsh()
  let picked = 0
  const open = () =>
    start({
      folder,
      port: 0,
      launch: ssh.launch,
      pickKey: async () => {
        picked++
        return keyPath
      },
    })
  let app = await open()
  t.after(async () => {
    await app.close()
    rmSync(folder, { recursive: true, force: true })
  })
  let call = await client(app)
  assert.equal((await call('pick_key')).status, 409)
  assert.equal((await call('save_connection', save)).status, 409)
  assert.equal(picked, 0)
  await call('events')
  assert.equal((await (await call('pick_key')).json()).result, keyPath)
  assert.equal(picked, 1)
  assert.equal((await call('save_settings', { settings: prefs })).status, 200)
  const response = await (
    await call('save_connection', { ...save, target: { ...target, extra: 'not-persisted' } })
  ).json()
  assert.deepEqual(response.result, {
    ...prefs,
    profiles: [alias, save.alias],
    direct: [save.alias],
    autoConnect: save.alias,
  })
  assert.equal((await call('save_connection', save)).status, 400)
  assert.equal((await call('save_connection', { ...save, alias, edit: true })).status, 400)
  const changed = { ...response.result, interval: 60, targets: { [save.alias]: { host: 'other.invalid' } } }
  assert.equal((await call('save_settings', { settings: changed })).status, 200)
  await app.close()
  app = await open()
  assert.equal(ssh.children.length, 0)
  call = await client(app)
  const events = await call('events')
  const first = (await events.body.pipeThrough(new TextDecoderStream()).getReader().read()).value
  assert(!first.includes('keyPath') && !first.includes('server.invalid'))
  assert.equal(JSON.parse(first).data.autoConnect, save.alias)
  assert.deepEqual((await (await call('connection', { alias: save.alias })).json()).result, target)
  assert.equal((await call('connect', { alias: save.alias })).status, 200)
  assert.deepEqual(ssh.children[0].target, target)
  assert.equal((await call('save_connection', { ...save, edit: true })).status, 400)
  assert.equal((await call('save_settings', { settings: prefs })).status, 400)
  assert.equal((await call('disconnect')).status, 200)
  assert.equal((await call('save_settings', { settings: prefs })).status, 200)
  assert.equal((await call('connection', { alias: save.alias })).status, 400)
  assert(existsSync(keyPath))
  await app.close()
  const db = new History(folder)
  try {
    assert.equal(db.target(save.alias), undefined)
    assert.equal(db.prefs.autoConnect, '')
    assert.deepEqual(db.prefs.profiles, [alias])
  } finally {
    db.close()
  }
})

test('role checks precede transmission even with a permissive synthetic peer', async () => {
  for (const [role, allowed, denied] of [
    ['viewer', 'history', 'players'],
    ['accounts', 'accounts', 'logs'],
    ['operator', 'players', 'accounts'],
  ]) {
    const peer = fakeSsh(role)
    const s = new Session({ prefs, record() {} }, () => {}, peer.launch)
    try {
      await s.connect(alias)
      if (role === 'viewer') assert.throws(() => s.unlock(true))
      else s.unlock(true)
      await s.request(allowed, {}, alias)
      assert.throws(() => s.request(denied, {}, alias))
      assert.throws(() => s.request('account', { action: 'clear-progress', confirm: true }, alias))
      assert.throws(() => s.request('restore', { confirm: true }, alias))
      assert.deepEqual(
        peer.requests.map((r) => r.op),
        ['overview', 'subscribe', allowed]
      )
    } finally {
      s.disconnect()
    }
  }
})

test('pressure, inactivity, delta aggregation and uncertain commands are never replayed', async () => {
  const db = new History()
  db.update(prefs)
  const ssh = fakeSsh()
  const events = []
  const s = new Session(db, (event, data) => events.push({ event, data }), ssh.launch)
  try {
    await s.connect(alias)
    const first = ssh.children[0]
    const ts = Date.now() + 100
    first.event('delta', { ts, level: 3, online: 9, privateField: 'synthetic', controls: { login: true } })
    assert.equal(s.interval(), 60)
    assert.equal(s.sample.rx, 412)
    first.event('delta', { ts: ts + 10, level: 0 })
    assert.equal(s.interval(), 10)
    assert.equal(s.sample.online, 9)
    assert(!JSON.stringify(await db.query(alias, 60)).includes('privateField'))
    s.unlock(true)
    s.lastActivity = Date.now() - 601000
    assert.throws(() => s.request('kick', { confirm: true }, alias))
    assert.equal(s.interval(), 120)
    s.activity({ idle: false, hidden: false })
    s.unlock(true)
    first.hold = 'kick'
    const uncertain = s.request('kick', { confirm: true }, alias)
    first.kill()
    await assert.rejects(uncertain, /结果未知/)
    assert(!s.unlocked && !s.ready)
    for (let i = 0; i < 60 && !s.ready; i++) await sleep(50)
    assert(s.ready && !s.unlocked)
    assert.equal(ssh.children.length, 2)
    assert.equal(ssh.requests.filter((r) => r.op === 'kick').length, 1)
    assert(events.some((r) => r.event === 'alert' && r.data.level === 'resolved'))
    assert(s.meter.tx > 0 && s.meter.rx > 0)
  } finally {
    s.disconnect()
    db.close()
  }
})

test('history aggregates only numeric summaries, separates aliases and weights actual coverage', async () => {
  const db = new History()
  try {
    const ts = Date.now() - 2600000
    for (let i = 0; i < 2200; i++) {
      const item = {
        ts: ts + i * 1000,
        ms: 1000,
        online: i % 20,
        unexpected: 1,
        tx: 3,
        rx: 5,
        state: 'healthy',
        note: 'forbidden',
      }
      db.record(alias, item)
      db.record(alias, item)
    }
    const result = await db.query(alias, 60)
    assert(result.items.length <= 1601)
    assert.equal(
      result.items.reduce((v, r) => v + r.unexpected, 0),
      2200
    )
    assert(!JSON.stringify(result).includes('forbidden'))
    assert.deepEqual((await db.query('other', 60)).items, [])
    await assert.rejects(db.query(alias, 60 * 24 * 32))
    const row = merge(merge(null, { state: 'healthy', ms: 2000, rx: 100, tx: 200, p95: 120 }), {
      state: 'failed',
      ms: 2000,
      p95: 50,
    })
    merge(row, { state: 'healthy', ms: 1000, rx: 400, tx: 500 })
    assert.deepEqual(
      [row.rx, row.tx, row.p95, row.networkMs, row.healthyMs, row.ms],
      [200, 300, 120, 3000, 3000, 5000]
    )
  } finally {
    db.close()
  }
})

test('backup chunks are verified, never overwritten and removed on abort or mismatch', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'ops-download-'))
  const name = 'garden-1000000000-01234567.sqlite'
  const data = Buffer.alloc(51111, 11)
  const digest = createHash('sha256').update(data).digest('hex')
  const controller = new AbortController()
  let valid = false,
    requests = 0
  const session = {
    unlocked: true,
    session: 1,
    async backup(n, offset) {
      requests++
      const payload = data.subarray(offset, offset + 49152)
      assert.equal(n, name)
      return {
        size: data.length,
        offset,
        sha256: valid ? digest : '0'.repeat(64),
        data: payload.toString('base64'),
        eof: offset + payload.length === data.length,
      }
    },
  }
  const dir = join(folder, 'downloads')
  const run = (n = name) => download(folder, session, n, controller.signal, () => {})
  try {
    await assert.rejects(run('../' + name))
    await assert.rejects(run(), /内容不完整/)
    assert.deepEqual(readdirSync(dir), [])
    valid = true
    await run()
    assert(readFileSync(join(dir, name)).equals(data))
    const previous = requests
    await assert.rejects(run(), /同名/)
    assert.equal(requests, previous)
    controller.abort()
    await assert.rejects(run(name.replace('01234567', 'abcdef12')), /取消/)
    assert.equal(requests, previous)
    assert.deepEqual(readdirSync(dir), [name])
  } finally {
    rmSync(folder, { force: true, recursive: true })
  }
})
