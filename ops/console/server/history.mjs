import { DatabaseSync } from 'node:sqlite'
import { join } from 'node:path'
import { setImmediate } from 'node:timers/promises'

export class PublicError extends Error {}
export function requireValue(value, message = '请求参数无效') {
  if (!value) throw new PublicError(message)
}
export const validAlias = (name) => typeof name === 'string' && /^[a-zA-Z0-9][a-zA-Z0-9_.-]{0,62}$/.test(name)
export const intervals = [2, 10, 60, 120]
const day = 86400000
const maxDays = 31
const games = ['mahjong', 'doudizhu', 'property', 'snow']
const totals = new Set([
  'drops',
  'unexpected',
  'resume',
  'settled',
  'nicDrops',
  ...games.map((g) => g + 'Done'),
])
const rates = new Set(['rx', 'tx', 'wsRx', 'wsTx', 'cpu', 'hostCpu', 'retrans', 'packed'])
const peaks = new Set([
  'rxPeak',
  'txPeak',
  'p50',
  'p95',
  'p99',
  'level',
  'admission',
  'disk',
  'wait',
  'db',
  'slow',
  'online',
  'rss',
  ...games.map((g) => g + 'Playing'),
])
const numeric = [
  ...totals,
  ...rates,
  ...peaks,
  'ms',
  'world',
  'rooms',
  'active',
  'bots',
  'viewers',
  'free',
  'queued',
  'pending',
  'capacity',
]
const states = ['healthy', 'starting', 'stopped', 'stalled', 'failed', 'unavailable', 'off']
const festivals = [
  'health',
  'certificates',
  'backup',
  'pause',
  'priority-clock',
  'fireworks',
  'gradual',
  'resume',
]

export function settings(input) {
  const { profiles, interval, notifications, background, autoConnect = '' } = input
  requireValue(
    Array.isArray(profiles) &&
      profiles.length <= 50 &&
      profiles.every(validAlias) &&
      new Set(profiles).size === profiles.length,
    '请检查连接名称，最多保存 50 项'
  )
  requireValue(autoConnect === '' || profiles.includes(autoConnect), '请选择已保存的自动连接目标')
  requireValue(
    intervals.includes(interval) && typeof notifications === 'boolean' && typeof background === 'boolean'
  )
  return { profiles, interval, notifications, background, autoConnect }
}

// Explicit projections. Do not persist identities, log entries, account results or credentials.
export function clean(point) {
  if (!Number.isSafeInteger(point?.ts) || point.ts < 1e12 || point.ts > 5e12) return null
  const row = { ts: point.ts }
  for (const key of numeric) if (Number.isFinite(point[key])) row[key] = point[key]
  for (const key of ['critical', 'paused']) if (typeof point[key] === 'boolean') row[key] = point[key]
  if (states.includes(point.state)) row.state = point.state
  if (festivals.includes(point.festival)) row.festival = point.festival
  return row
}

export function merge(a, b) {
  if (!a) return { ...b }
  const span = (r) => Math.max(0, r.ms || 0)
  const coverage = (r) => r.networkMs ?? (r.rx != null && r.tx != null ? span(r) : 0)
  const good = (r) => r.healthyMs ?? (r.state === 'healthy' ? span(r) : 0)
  const [first, last, netA, netB, healthy] = [span(a), span(b), coverage(a), coverage(b), good(a) + good(b)]
  for (const [k, y] of Object.entries(b)) {
    const x = a[k]
    if (Number.isFinite(x) && Number.isFinite(y)) {
      if (totals.has(k)) {
        a[k] = x + y
        continue
      }
      if (peaks.has(k)) {
        a[k] = Math.max(x, y)
        continue
      }
      if (rates.has(k)) {
        const [m, n] = ['rx', 'tx', 'retrans'].includes(k) ? [netA, netB] : [first, last]
        if (m + n) {
          a[k] = (x * m + y * n) / (m + n)
          continue
        }
      }
    }
    if (k === 'critical' && x) continue
    a[k] = y
  }
  a.ms = first + last
  a.networkMs = netA + netB
  a.healthyMs = healthy
  return a
}

export class History {
  #db
  #targets = new Map()
  #write
  #range
  #lastSweep = 0
  constructor(folder) {
    this.#db = new DatabaseSync(folder ? join(folder, 'monitor.sqlite') : ':memory:')
    this.#db.exec(`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA trusted_schema=OFF;
      PRAGMA busy_timeout=1500;
      CREATE TABLE IF NOT EXISTS settings(k INTEGER PRIMARY KEY,v TEXT NOT NULL);
      CREATE TABLE IF NOT EXISTS points(alias TEXT NOT NULL,ts INTEGER NOT NULL,data TEXT NOT NULL,
        PRIMARY KEY(alias,ts)) WITHOUT ROWID;
      CREATE INDEX IF NOT EXISTS expiry ON points(ts);`)
    this.#write = this.#db.prepare('INSERT OR IGNORE INTO points VALUES(?,?,?)')
    this.#range = this.#db.prepare(
      'SELECT ts,data FROM points WHERE alias=? AND ts>? AND ts<=? ORDER BY ts LIMIT 1024'
    )
    try {
      const saved = JSON.parse(this.#db.prepare('SELECT v FROM settings WHERE k=1').get()?.v)
      const prefs = settings(saved)
      this.#targets = new Map(
        Object.entries(saved.targets ?? {}).filter(([name]) => prefs.profiles.includes(name))
      )
      this.prefs = { ...prefs, direct: [...this.#targets.keys()] }
    } catch {
      this.prefs = {
        profiles: [],
        interval: 10,
        notifications: false,
        background: true,
        autoConnect: '',
        direct: [],
      }
    }
  }
  target(alias) {
    return this.#targets.get(alias)
  }
  saveTarget(alias, target, edit, automatic) {
    const { profiles, autoConnect } = this.prefs
    requireValue(validAlias(alias), '连接名称须以字母或数字开头，可包含点、连字符和下划线，最多 63 位')
    requireValue(typeof edit === 'boolean' && typeof automatic === 'boolean')
    requireValue(
      edit ? this.#targets.has(alias) : !profiles.includes(alias),
      edit ? '连接已移除' : '连接名称已使用'
    )
    this.#store(
      {
        ...this.prefs,
        profiles: edit ? profiles : [...profiles, alias],
        autoConnect: automatic ? alias : autoConnect === alias ? '' : autoConnect,
      },
      new Map(this.#targets).set(alias, target)
    )
  }
  update(input) {
    this.#store(input, this.#targets)
  }
  #store(input, targets) {
    const value = settings(input)
    // Keep the connection details and default in one atomic write. General preferences
    // never expose key paths and cannot add or replace SSH parameters.
    const kept = new Map([...targets].filter(([name]) => value.profiles.includes(name)))
    const saved = { ...value, targets: Object.fromEntries(kept) }
    this.#db.prepare('INSERT OR REPLACE INTO settings VALUES(1,?)').run(JSON.stringify(saved))
    this.#targets = kept
    this.prefs = { ...value, direct: [...kept.keys()] }
  }
  record(alias, sample) {
    const row = clean(sample)
    if (!validAlias(alias) || !row) return
    this.#write.run(alias, row.ts, JSON.stringify(row))
    const t = Date.now()
    if (t - this.#lastSweep > 3600000) {
      this.#db.prepare('DELETE FROM points WHERE ts<?').run(t - maxDays * day)
      this.#lastSweep = t
    }
  }
  async query(alias, minutes, signal) {
    requireValue(validAlias(alias) && Number.isInteger(minutes) && minutes >= 1 && minutes <= maxDays * 1440)
    const end = Date.now() + 5000,
      start = end - 5000 - minutes * 60000
    const width = Math.max(1, Math.floor((minutes * 60000) / 1600))
    const items = []
    let previous = -1,
      cursor = start - 1,
      bucket = null
    while (!signal?.aborted) {
      const batch = this.#range.all(alias, cursor, end)
      for (const { ts, data } of batch) {
        cursor = ts
        const key = Math.floor((ts - start) / width)
        if (bucket && key !== previous) {
          items.push(bucket)
          bucket = null
        }
        previous = key
        bucket = merge(bucket, JSON.parse(data))
      }
      if (batch.length < 1024) break
      // Yield between chunks so a month-long query cannot starve SSH reads.
      await setImmediate()
    }
    if (bucket) items.push(bucket)
    return { items }
  }
  close() {
    this.#db.close()
  }
}
