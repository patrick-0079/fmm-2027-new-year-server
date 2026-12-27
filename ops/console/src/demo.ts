import type { Row, Sample } from './model'

// Pure synthetic fixtures. Neither an SSH alias nor a copy of production data.
const end = Date.parse('2026-12-31T23:49:30+08:00')
const wave = (n: number) => Math.round(Math.sin(n / 18) * 4 + Math.cos(n / 43) * 4 + Math.sin(n) * 1.6)
export const samples: Sample[] = Array.from({ length: 720 }, (_, i) => {
  const x = wave(i),
    k = wave(i + 30),
    n = 22 + Math.floor(i / 22) + x
  const tx = Math.round(
    9400 + n * 2448 + Math.sin(i * 0.24) * 7400 + 8600 * Math.cos(i * 0.82) + Math.max(0, k) * 975
  )
  const rx = Math.round(5800 + n * 871 + Math.cos(i * 0.23) * 3600 + 640 * x)
  return {
    ts: end - (719 - i) * 10000,
    ms: 10000,
    online: n,
    capacity: 80,
    rooms: Math.round(n / 6),
    active: Math.round(n / 7),
    world: Math.max(1, Math.round(n * 0.46)),
    viewers: Math.round(n / 9),
    bots: 6,
    slow: 0,
    cpu: 6 + x * 0.31,
    hostCpu: 23 + k * 0.86,
    rss: 38723328 + 11264 * i,
    free: 31670000000,
    rx,
    tx,
    rxPeak: rx * 1.16,
    txPeak: tx * 1.09,
    wsTx: tx * 0.93,
    wsRx: rx * 0.9,
    p50: 31 + x,
    p95: 55 + k,
    p99: 83 + x,
    retrans: 0.16,
    nicDrops: 0,
    drops: 0,
    queued: 1,
    pending: 240,
    unexpected: i === 621 ? 1 : 0,
    resume: i === 622 ? 1 : 0,
    packed: 42,
    mahjongPlaying: Math.round(n / 20),
    doudizhuPlaying: Math.round(n / 27),
    propertyPlaying: Math.round(n / 33),
    snowPlaying: Math.round(n / 43),
    mahjongDone: i % 92 === 0 ? 1 : 0,
    doudizhuDone: i % 27 === 0 ? 1 : 0,
    propertyDone: i % 99 === 0 ? 1 : 0,
    snowDone: i % 37 === 0 ? 1 : 0,
    level: 0,
    admission: 0,
    disk: 0,
    db: Math.max(0, k),
    wait: Math.max(0, x),
    critical: false,
    state: 'healthy',
    paused: false,
    festival: i > 691 ? 'health' : null,
    missing: [],
  }
})
const sample = samples.at(-1)!
const matches = (rooms: number, active: number, players: number, bots: number, spectators: number) => ({
  rooms,
  active,
  players,
  bots,
  spectators,
})
export const overview: Row = {
  sample,
  role: 'admin',
  version: '2.1.0 · 离线示例',
  uptime: 96318,
  restarts: 0,
  capacity: 80,
  mode: 'auto',
  units: { game: 'active', ops: 'active', watch: 'active' },
  maintenance: {
    lastBackup: end - 484000,
    backupOk: true,
    backupMs: 38,
    backupBytes: 864256,
    certificate: 'ok',
  },
  archive: { ok: true },
  host: {
    io: { dbBytes: 884736, dbWal: 160000, recoveryWal: 88000, readBytes: 0, writtenBytes: 8864 },
    fd: { used: 76, limit: 2048 },
    cpu: {
      threads: [
        { role: 'fmm-game', cpuPct: 2.8, queueUs: 23 },
        { role: 'fmm-worker', cpuPct: 2.1, queueUs: 12 },
        { role: 'fmm-guard', cpuPct: 0.3, queueUs: 0 },
      ],
    },
  },
  worker: {},
  log: { depth: 0 },
  gauges: {
    rooms: {
      mahjong: matches(3, 3, 10, 2, 2),
      doudizhu: matches(2, 2, 5, 1, 1),
      snow: matches(2, 1, 6, 2, 2),
      property: matches(2, 2, 7, 1, 1),
      recovery: { pendingRooms: 0, missingPlayers: 0 },
    },
    dirty: 1,
  },
  pressure: { cpu: 23, memory: 36.5, network: 8.9, disk: 12.3, fd: 4.1, lateness: 1 },
  service: { observed: { cpu: 0, memory: 0, network: 0, fd: 0, database: 0, safe: 0, disk: 0 } },
  controls: {
    login: true,
    rooms: true,
    fireworks: true,
    spectate: true,
    mahjong: true,
    doudizhu: true,
    snow: true,
    property: true,
  },
  db: { capacity: 1024, inFlightMs: 0, unverifiedMs: 0, verified: true, writePause: false },
}
const names = ['雪松', '云雀', '北风', '琥珀', '小麦', '鹊羽', '晴空', '微光', '薄荷', '白桦', '铃兰', '晨星']
const rooms = [
  'mahjong',
  'mahjong',
  'mahjong',
  'doudizhu',
  'doudizhu',
  'snow',
  'snow',
  'property',
  'property',
].map((game, i) => ({
  game,
  id: i + 1,
  players: 3,
  bots: i % 2,
  viewers: 1,
  active: i !== 6,
  phase: i === 6 ? '等待开局' : '对局中',
  seconds: 456 + i * 28,
  idleSec: i + 1,
  paused: false,
  private: i === 3,
  waiting: 0,
  globalPause: false,
  recovering: false,
  round: 2,
  step: 5,
  away: 0,
  computeUs: 18879,
  broadcastUs: 3306,
  tx: 888888 + i * 32452,
  rx: 53400 + i * 88,
  members: [i * 3 + 1, i * 3 + 2, i * 3 + 3],
}))
const players = Array.from({ length: sample.online }, (_, i) => {
  const room = rooms[Math.floor(i / 3)]
  return {
    id: i + 1,
    name: names[i % 12] + (i >= 12 ? String(Math.floor(i / 12) + 1) : ''),
    scene: room ? '游戏室' : i % 3 ? '小镇' : '花海',
    room: room?.id,
    game: room?.game,
    generation: i + 1,
    tx: 952146 + i * 888,
    rx: 88466 + i * 24,
    onlineSec: 1256 - i * 7,
    queued: 0,
    pending: 0,
    resumes: 0,
    ping: 24 + Math.abs(wave(i)) * 5,
    perks: i % 3 ? [] : ['cow'],
    outfit: '冬日来信',
    progress: { 烟花: 7, 足迹: 24 },
  }
})
const accounts = players.map((p) => ({ ...p, account: 'demo_' + p.id, enabled: true }))
const logs = [
  { ts: end - 8500, level: 'INFO', event: 'service.festival', message: '跨年专项检查' },
  { ts: end - 92000, level: 'INFO', event: 'backup.verified', message: '自动备份校验通过' },
]
export function query(op: string, a: Row = {}): Row {
  if (op === 'overview') return overview
  if (op === 'player') return players.find((p) => p.id === a.id) ?? {}
  if (op === 'history') return { items: samples.slice(-Math.ceil(a.minutes * 6)) }
  if (op === 'accounts') {
    const filtered = accounts.filter(
      (p) => !a.query || p.name.includes(a.query) || p.account.includes(a.query)
    )
    return { items: filtered.slice(a.offset, a.offset + a.limit), total: filtered.length }
  }
  const data: Row = {
    players,
    rooms,
    events: [{ ts: end - 668000, level: 'INFO', event: 'guard.changed', message: '保护等级恢复至 L0' }],
    logs: logs.filter((l) => (!a.level || a.level === l.level) && (!a.event || l.event.startsWith(a.event))),
    audit: [{ ts: end - 444400, level: 'AUDIT', event: 'backup', message: '已受理' }],
    jobs: [],
    backups: [
      { name: 'garden-1798731680000-aaaaaaaa.sqlite', ts: end - 484000, size: 864256, verified: true },
    ],
    versions: [{ name: '示例版本 2.1.0', current: true, verified: true }],
  }
  if (!(op in data)) throw Error('离线示例不支持写入')
  return { items: data[op] }
}
