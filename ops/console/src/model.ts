export type Row = Record<string, any>
export type Settings = {
  profiles: string[]
  direct: string[]
  autoConnect: string
  interval: number
  notifications: boolean
  background: boolean
}
export type SshTarget = {
  host: string
  port: number
  user: string
  keyPath: string
}
export type Link = {
  state: 'offline' | 'connected' | 'connecting' | 'disconnected'
  alias: string
  message?: string
}
export type Sample = {
  ts: number
  ms: number
  [k: string]: any
}
export const roles: Row = { viewer: '只读', accounts: '账号管理', operator: '运维', admin: '管理员' }
export const games: Row = { mahjong: '麻将', doudizhu: '斗地主', snow: '雪球大战', property: '星愿大富翁' }
export const states: Row = {
  healthy: '运行正常',
  stalled: '失去响应',
  failed: '运行故障',
  unavailable: '状态未知',
  stopped: '已停止',
  starting: '启动中',
  off: '监控关闭',
  connected: '已连接',
  disconnected: '未连接',
  connecting: '连接中',
  offline: '连接中断',
  active: '运行中',
  inactive: '未运行',
  auto: '自动保护',
  observe: '仅观察',
  unknown: '未知',
  ok: '正常',
  invalid: '无效',
  urgent: '即将过期',
  expired: '已过期',
  disabled: '未启用',
  renew: '即将续期',
}
export const controls: Row = {
  login: '新玩家入场',
  rooms: '新建对局',
  fireworks: '手动烟花',
  spectate: '新增观战',
  ...games,
}
export const fmt = (v: unknown, suffix = '', decimals = 1) =>
  typeof v === 'number' && Number.isFinite(v) ? +v.toFixed(decimals) + suffix : '—'
export const bytes = (n?: number, per = false) => {
  if (n == null || !Number.isFinite(n)) return '—'
  const units = ['B', 'KiB', 'MiB', 'GiB', 'TiB']
  const i = Math.min(4, Math.floor(Math.log2(Math.max(1, n)) / 10))
  return fmt(n / 1024 ** i, ' ' + units[i] + (per ? '/s' : ''), i ? 2 : 0)
}
export const duration = (seconds?: number) => {
  if (seconds == null || !Number.isFinite(seconds)) return '—'
  const n = Math.max(0, Math.floor(seconds))
  const units = [
    Math.floor(n / 86400) + '天',
    (Math.floor(n / 3600) % 24) + '时',
    (Math.floor(n / 60) % 60) + '分',
    (n % 60) + '秒',
  ]
  return n >= 86400
    ? units.slice(0, 3).join(' ')
    : n >= 3600
      ? units.slice(1, 3).join(' ')
      : n >= 60
        ? units.slice(2).join(' ')
        : units[3]
}
const dateFormatter = new Intl.DateTimeFormat('zh-CN', {
  timeZone: 'Asia/Shanghai',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  second: '2-digit',
  hourCycle: 'h23',
})
export const time = (t?: number, full = false) =>
  t && Number.isFinite(t) && Math.abs(t) < 8.64e15 ? dateFormatter.format(t).slice(full ? 0 : -8) : '—'
export const label = (key: string | undefined) => (key ? (states[key] ?? games[key] ?? key) : '—')
export const read = (v: unknown) =>
  v == null
    ? '—'
    : typeof v === 'boolean'
      ? v
        ? '是'
        : '否'
      : typeof v === 'object'
        ? JSON.stringify(v)
        : String(v)
export const guardTone = (v?: number) => (v == null ? 'muted' : v >= 4 ? 'danger' : v > 0 ? 'warn' : 'good')
export const summary = (samples: Sample[]) => {
  let online = 0,
    known = 0,
    total = 0,
    rx = 0,
    tx = 0,
    drops = 0,
    healthy = 0,
    rxPeak = 0,
    txPeak = 0
  let prev = 0,
    networkMs = 0
  for (const s of samples) {
    if (!s.ts || s.ts <= prev) continue
    const ms = Math.min(s.ms || 0, s.ts - prev)
    prev = s.ts
    if (typeof s.online === 'number') {
      known++
      online = Math.max(online, s.online)
    }
    if (ms <= 0) continue
    healthy += Math.min(ms, s.healthyMs ?? (s.state === 'healthy' ? ms : 0))
    total += ms
    if (s.rx != null && s.tx != null) {
      const coverage = Math.min(ms, s.networkMs ?? ms)
      networkMs += coverage
      rx += (s.rx * coverage) / 1000
      tx += (s.tx * coverage) / 1000
      rxPeak = Math.max(rxPeak, s.rxPeak ?? s.rx)
      txPeak = Math.max(txPeak, s.txPeak ?? s.tx)
    }
    drops += s.unexpected ?? 0
  }
  return {
    online: known ? online : null,
    total,
    networkMs,
    rx,
    tx,
    drops,
    rxPeak,
    txPeak,
    uptime: total > 0 ? (healthy * 100) / total : null,
  }
}

export function csv(rows: unknown[][]) {
  return (
    '\ufeff' +
    rows
      .map((row) =>
        row
          .map((cell) => {
            let v = cell == null ? '' : read(cell)
            if (typeof cell !== 'number' && /^[\t\r\n]|^\s*[=+@-]/.test(v)) v = "'" + v
            return '"' + v.replaceAll('"', '""') + '"'
          })
          .join(',')
      )
      .join('\r\n')
  )
}

export function readAccounts(text: string) {
  const lines = text
    .replace(/^\uFEFF/, '')
    .trim()
    .split(/\r?\n/)
    .filter((v) => v.trim())
  if (/^(账号|account)\s*[,\t]/i.test(lines[0]?.replaceAll('"', '') ?? '')) lines.shift()
  if (!lines.length || lines.length > 100) throw Error('请导入 1–100 行账号和昵称')
  const ids = new Set()
  return lines.map((line, i) => {
    const [account, name, ...rest] = line.split(/[,\t]/).map((v) => v.trim().replace(/^"(.*)"$/, '$1'))
    if (
      rest.length ||
      !/^[a-z0-9_]{3,24}$/i.test(account) ||
      !/^[\p{Script=Han}a-zA-Z0-9]{1,12}$/u.test(name || '') ||
      /\d{5}/.test(name) ||
      ids.has(account.toLowerCase())
    )
      throw Error('请检查第 ' + (i + 1) + ' 条记录的格式和重复账号')
    ids.add(account.toLowerCase())
    return { account, name }
  })
}
