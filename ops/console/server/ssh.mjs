import { spawn } from 'node:child_process'
import { isIP } from 'node:net'
import { isAbsolute, join, relative } from 'node:path'
import { lstatSync, readFileSync } from 'node:fs'
import { PublicError, requireValue, validAlias, intervals } from './history.mjs'
import { allow, writes } from './permissions.mjs'

const command = '/usr/local/libexec/fmm-ops --console'
const failed = 'SSH 连接失败，请核对主机、端口、SSH 用户、密钥、已信任的主机指纹和远端运维服务'
const uncertain = '连接中断或操作超时，结果未知。请先核对审计和实际状态，勿重复提交'
const offline = 'SSH 未连接，未发送请求'

export function directTarget(input) {
  requireValue(isObject(input))
  const { host, port, user = '', keyPath } = input
  requireValue(
    typeof host === 'string' && host.length <= 253 && !/[\s%]/.test(host),
    '请输入主机名或 IP 地址'
  )
  const name =
    host.startsWith('[') && host.endsWith(']') && isIP(host.slice(1, -1)) === 6 ? host.slice(1, -1) : host
  requireValue(
    isIP(name) ||
      (/[a-z]/i.test(name) &&
        name.split('.').every((part) => /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/i.test(part))),
    '主机请填写域名、IPv4 或 IPv6 地址，端口和用户请单独填写'
  )
  requireValue(Number.isInteger(port) && port >= 1 && port <= 65535, 'SSH 端口须为 1 到 65535 的整数')
  requireValue(
    typeof user === 'string' && (user === '' || /^[a-z0-9_][a-z0-9._-]{0,63}$/i.test(user)),
    '请检查 SSH 用户名'
  )
  requireValue(
    typeof keyPath === 'string' &&
      keyPath.length <= 2048 &&
      isAbsolute(keyPath) &&
      !/[\x00-\x1f\x7f%]|\$\{|-----BEGIN|^[\\/]{2}/i.test(keyPath) &&
      (process.platform !== 'win32' || /^[a-z]:[\\/][^:"<>|?*]+$/i.test(keyPath)),
    '请填写本机密钥文件的绝对路径，不要粘贴密钥内容'
  )
  let file
  try {
    file = lstatSync(keyPath, { throwIfNoEntry: false })
  } catch {
    // Avoid echoing a private path from a filesystem error.
  }
  requireValue(file?.isFile(), '密钥文件不可用，请检查路径、文件类型和访问权限')
  return { host: name, port, user, keyPath }
}

// The optional launcher config can describe one dedicated operator. Only reuse
// that username for the same host, port and key. Complex configs belong to alias mode.
function configuredUser(config, target) {
  if (!config || !isAbsolute(config) || !relative(config, target.keyPath)) return ''
  try {
    const file = lstatSync(config)
    if (!file.isFile() || file.size > 32768) return ''
    const fields = new Map()
    for (const line of readFileSync(config, 'utf8').split(/\r?\n/)) {
      const [, option, raw] = /^(\w+)\s+(.+)$/.exec(line.trim()) ?? []
      if (!option) continue
      const key = option.toLowerCase()
      if (key === 'include' || key === 'match' || fields.has(key)) return ''
      fields.set(key, raw.replace(/^"(.+)"$/, '$1'))
    }
    const key = fields.get('identityfile')
    const user = fields.get('user')
    if (
      fields.has('host') &&
      fields.get('hostname')?.toLowerCase() === target.host.toLowerCase() &&
      Number(fields.get('port') ?? 22) === target.port &&
      key &&
      isAbsolute(key) &&
      !relative(key, target.keyPath) &&
      user &&
      /^[a-z0-9_][a-z0-9._-]{0,63}$/i.test(user)
    )
      return user
  } catch {
    // A direct connection does not depend on the presence of an alias config.
  }
  return ''
}

export function sshArgs(alias, config, target) {
  requireValue(validAlias(alias), '无效 SSH 别名')
  const args = []
  let destination = alias
  if (target !== undefined) {
    const connection = directTarget(target)
    const { host, port, keyPath } = connection
    const user = connection.user || configuredUser(config, connection)
    // Do not inherit a HostName override, additional identities or a proxy from an alias.
    args.push('-F', 'none', '-oIdentitiesOnly=yes', '-p', String(port), '-i', keyPath)
    if (user) args.push('-l', user)
    destination = host
  } else if (config !== undefined) {
    requireValue(
      isAbsolute(config) && lstatSync(config, { throwIfNoEntry: false })?.isFile(),
      '本机专用 SSH 配置不可用，请检查 FMM_OPS_SSH_CONFIG'
    )
    args.push('-F', config)
  }
  return [
    ...args,
    '-T',
    '-oBatchMode=yes',
    '-oStrictHostKeyChecking=yes',
    '-oPasswordAuthentication=no',
    '-oKbdInteractiveAuthentication=no',
    '-oForwardAgent=no',
    '-oForwardX11=no',
    '-oClearAllForwardings=yes',
    '-oConnectTimeout=10',
    '-oServerAliveInterval=90',
    '-oServerAliveCountMax=2',
    '-oControlMaster=no',
    '-oControlPath=none',
    '-oRemoteCommand=none',
    '-oPermitLocalCommand=no',
    '-oLogLevel=ERROR',
    '--',
    destination,
    command,
  ]
}

function startSsh(alias, target) {
  const exe =
    process.platform === 'win32'
      ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'OpenSSH', 'ssh.exe')
      : '/usr/bin/ssh'
  return spawn(exe, sshArgs(alias, process.env.FMM_OPS_SSH_CONFIG, target), {
    windowsHide: true,
    shell: false,
    stdio: ['pipe', 'pipe', 'ignore'],
  })
}

function isObject(value) {
  return !!value && typeof value === 'object' && !Array.isArray(value)
}

// A request belongs to exactly one child process. Pending writes are never replayed.
export class Session {
  child = null
  session = 0
  pending = new Map()
  timer = null
  watch = null
  alias = ''
  ready = false
  danger = false
  idle = false
  hidden = false
  unlocked = false
  subscribed = 0
  role = ''
  retryDelay = 2000
  sample = null
  constructor(db, emit, launch = startSsh) {
    this.db = db
    this.emit = emit
    this.launch = launch
  }
  interval() {
    return this.idle
      ? 120
      : (this.hidden && this.db.prefs.background) || this.danger
        ? Math.max(this.db.prefs.interval, 60)
        : this.db.prefs.interval
  }
  lock() {
    this.unlocked = false
    this.emit('lock', null)
  }
  unlock(enabled) {
    requireValue(typeof enabled === 'boolean')
    this.checkIdle()
    if (enabled)
      requireValue(
        this.ready && !this.hidden && !this.idle && ['accounts', 'admin', 'operator'].includes(this.role),
        '当前状态无法解锁管理'
      )
    this.unlocked = enabled
    return enabled
  }
  activity({ hidden, idle, inactiveMs = 0 }) {
    requireValue(
      typeof hidden === 'boolean' &&
        typeof idle === 'boolean' &&
        Number.isSafeInteger(inactiveMs) &&
        inactiveMs >= 0
    )
    this.lastActivity = Date.now() - Math.min(600000, inactiveMs)
    this.hidden = hidden
    this.idle = idle || inactiveMs >= 600000
    if (hidden || this.idle) this.lock()
    this.resubscribe()
  }
  checkIdle() {
    if (!this.idle && Date.now() - this.lastActivity >= 600000) {
      this.idle = true
      this.lock()
      this.resubscribe()
    }
  }
  resubscribe() {
    const interval = this.interval()
    if (!this.ready || this.subscribed === interval || this.pending.size >= 16) return
    const child = this.child
    this.subscribed = interval
    this.send('subscribe', { interval })
      .then((r) => {
        if (this.child === child && this.subscribed === interval) this.emit('interval', r.interval)
      })
      .catch(() => this.drop(child))
  }
  async connect(alias) {
    requireValue(validAlias(alias) && this.db.prefs.profiles.includes(alias), '请先保存有效的 SSH 别名')
    requireValue(!this.alias, '已有活动连接，请先断开')
    this.alias = alias
    this.lastActivity = Date.now()
    this.meter = { tx: 0, rx: 0, since: Date.now(), samples: 0, summaryBytes: 0 }
    this.retryDelay = 2000
    return this.open(false)
  }
  async open(reconnecting) {
    const alias = this.alias
    this.emit('link', { state: 'connecting', alias })
    const generation = ++this.session
    this.danger = false
    this.ready = false
    this.sample = null
    this.seq = 0
    this.buffer = Buffer.alloc(0)
    let child
    try {
      child = this.launch(alias, this.db.target?.(alias))
      this.child = child
      const drop = () => this.drop(child)
      child.once('error', drop)
      child.once('close', drop)
      child.stdin.on('error', drop)
      child.stdout.on('error', drop)
      child.stdout.on('data', (buf) => {
        if (this.child !== child) return
        try {
          this.receive(buf)
        } catch {
          drop()
        }
      })
      const interval = this.interval()
      const [overview, result] = await Promise.all([
        this.send('overview', {}, 30000),
        this.send('subscribe', { interval }, 30000),
      ])
      requireValue(
        this.child === child &&
          isObject(overview) &&
          allow(overview.role, 'overview') &&
          intervals.includes(result.interval)
      )
      this.subscribed = result.interval
      this.emit('interval', result.interval)
      this.ready = true
      this.role = overview.role
      this.retryDelay = 2000
      this.emit('link', { state: 'connected', alias })
      if (reconnecting) {
        this.emit('overview', overview)
        this.emit('alert', { ts: Date.now(), level: 'resolved', message: 'SSH 已重新连接，监控已恢复' })
      }
      this.watch = setInterval(() => {
        this.checkIdle()
        this.resubscribe()
        if (!this.pending.size && Date.now() - this.last > (this.interval() * 2 + 20) * 1000) drop()
      }, 5000)
      this.resubscribe()
      return overview
    } catch (e) {
      if (this.session === generation) {
        if (child) this.drop(child)
        if (reconnecting && this.alias) this.schedule()
        else this.alias = ''
      }
      throw e instanceof PublicError && !child ? e : new PublicError(failed)
    }
  }
  schedule() {
    if (!this.alias || this.timer) return
    this.emit('link', { state: 'offline', alias: this.alias, message: 'SSH 中断，正在自动重连' })
    this.timer = setTimeout(() => {
      this.timer = null
      this.open(true).catch(() => {})
    }, this.retryDelay)
    this.retryDelay = Math.min(this.retryDelay * 2, 120000)
  }
  drop(child) {
    if (!child || child !== this.child) return
    this.child = null
    const connected = this.ready
    this.ready = false
    this.role = ''
    this.lock()
    clearInterval(this.watch)
    for (const entry of this.pending.values()) {
      clearTimeout(entry.timer)
      entry.reject(new PublicError(uncertain))
    }
    this.pending.clear()
    child.stdin.destroy()
    if (!child.killed) child.kill()
    if (connected && this.alias) this.schedule()
  }
  disconnect() {
    this.session++
    this.alias = ''
    clearTimeout(this.timer)
    this.timer = null
    this.drop(this.child)
    this.idle = this.hidden = this.unlocked = false
    this.sample = null
  }
  request(op, args, alias) {
    requireValue(this.ready && alias === this.alias, offline)
    requireValue(
      op !== 'subscribe' && op !== 'backup.read' && allow(this.role, op) && isObject(args),
      '此身份无操作权限'
    )
    requireValue(
      op !== 'account' || args.action !== 'clear-progress' || this.role === 'admin',
      '仅管理员可清档'
    )
    this.checkIdle()
    if (writes.has(op)) requireValue(this.unlocked && args.confirm === true, '管理已锁定或未确认操作')
    return this.send(op, args)
  }
  backup(name, offset, generation) {
    this.checkIdle()
    requireValue(
      this.ready && generation === this.session && this.unlocked && this.role === 'admin',
      '未获得下载权限或连接已变更'
    )
    requireValue(!this.danger, '服务压力较高或不可用，已中止下载')
    return this.send('backup.read', { name, offset, limit: 49152 })
  }
  send(op, args, timeout = 90000) {
    const child = this.child
    requireValue(child && !child.stdin.destroyed, offline)
    requireValue(this.pending.size < 16, '连接忙碌，未发送请求')
    const id = ++this.seq
    const data = Buffer.from(JSON.stringify({ id, op, args }) + '\n')
    requireValue(data.length <= 8000, '请求体过长')
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => this.drop(child), timeout)
      this.pending.set(id, { resolve, reject, timer })
      this.meter.tx += data.length
      try {
        child.stdin.write(data)
      } catch {
        this.drop(child)
      }
    })
  }
  receive(chunk) {
    this.last = Date.now()
    this.meter.rx += chunk.length
    this.buffer = this.buffer.length ? Buffer.concat([this.buffer, chunk]) : chunk
    for (;;) {
      const index = this.buffer.indexOf(10)
      if (index < 0) {
        requireValue(this.buffer.length <= 524288)
        break
      }
      requireValue(index > 0 && index <= 524288)
      const record = JSON.parse(this.buffer.toString('utf8', 0, index))
      this.buffer = this.buffer.subarray(index + 1)
      requireValue(isObject(record))
      if (record.event) {
        if (record.event === 'sample' || record.event === 'delta') {
          this.meter.samples++
          this.meter.summaryBytes += index + 1
        }
        this.event(record.event, record.data)
        continue
      }
      const entry = this.pending.get(record.id)
      requireValue(entry)
      this.pending.delete(record.id)
      clearTimeout(entry.timer)
      if (record.ok === true) entry.resolve(record.result)
      else
        entry.reject(
          new PublicError(typeof record.error === 'string' ? record.error.slice(0, 256) : '远端拒绝请求')
        )
    }
    this.emit('traffic', this.meter)
  }
  event(kind, data) {
    requireValue(isObject(data))
    if (kind === 'alert') {
      this.emit('alert', data)
      return
    }
    requireValue(kind === 'sample' || (kind === 'delta' && this.sample))
    this.sample = kind === 'sample' ? data : { ...this.sample, ...data }
    const s = this.sample
    this.danger = !!s.critical || s.state !== 'healthy' || [s.level, s.admission, s.disk].some((v) => v >= 3)
    this.resubscribe()
    try {
      this.db.record(this.alias, s)
    } catch {
      this.emit('alert', { ts: Date.now(), level: 'warning', message: '本机历史记录写入失败' })
    }
    this.emit('sample', s)
  }
}
