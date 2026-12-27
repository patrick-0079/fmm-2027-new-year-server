import { createServer } from 'node:http'
import { randomBytes, timingSafeEqual } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { join, resolve, relative, isAbsolute, sep } from 'node:path'
import { homedir } from 'node:os'
import { lstatSync, mkdirSync, readFileSync, realpathSync } from 'node:fs'
import { History, PublicError, requireValue } from './history.mjs'
import { Session, directTarget } from './ssh.mjs'
import { download } from './download.mjs'
import { pickKeyFile } from './desktop.mjs'

const base = fileURLToPath(new URL('..', import.meta.url))
const policy =
  "default-src 'none'; script-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'; object-src 'none'"
const headers = {
  'Content-Security-Policy': policy,
  'Referrer-Policy': 'no-referrer',
  'X-Content-Type-Options': 'nosniff',
  'X-Frame-Options': 'DENY',
  'Cross-Origin-Resource-Policy': 'same-origin',
  'Cross-Origin-Opener-Policy': 'same-origin',
  'Cache-Control': 'no-store',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=()',
}
const types = { js: 'text/javascript', css: 'text/css', svg: 'image/svg+xml' }
const defaultFolder =
  process.platform === 'win32'
    ? join(process.env.LOCALAPPDATA || join(homedir(), 'AppData', 'Local'), 'fmm-ops-web')
    : join(process.env.XDG_STATE_HOME || join(homedir(), '.local', 'state'), 'fmm-ops-web')

function inside(folder, file) {
  const child = relative(folder, file)
  return child === '' || (!isAbsolute(child) && child !== '..' && !child.startsWith('..' + sep))
}
function privateDirectory(folder) {
  requireValue(isAbsolute(folder) && !inside(base, folder), '运行目录需位于程序目录之外')
  mkdirSync(folder, { mode: 0o700, recursive: true })
  const st = lstatSync(folder)
  requireValue(
    st.isDirectory() &&
      !inside(realpathSync(base), realpathSync(folder)) &&
      (process.platform === 'win32' || (st.uid === process.getuid() && !(st.mode & 0o077))),
    '本机运行目录权限异常'
  )
  for (const name of ['monitor.sqlite', 'monitor.sqlite-shm', 'monitor.sqlite-wal']) {
    const f = lstatSync(join(folder, name), { throwIfNoEntry: false })
    requireValue(
      !f ||
        (f.isFile() &&
          f.nlink === 1 &&
          (process.platform === 'win32' || (f.uid === process.getuid() && !(f.mode & 0o077)))),
      '本机历史文件权限异常'
    )
  }
}

function json(res, status, body) {
  if (res.destroyed || res.writableEnded) return
  res.writeHead(status, { ...headers, 'Content-Type': 'application/json; charset=utf-8' })
  res.end(JSON.stringify(body))
}

async function body(req) {
  requireValue(req.headers['content-type'] === 'application/json' && !req.headers['content-encoding'])
  const chunks = []
  let len = 0
  for await (const chunk of req) {
    len += chunk.length
    requireValue(len <= 12288)
    chunks.push(chunk)
  }
  const args = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  requireValue(args && typeof args === 'object' && !Array.isArray(args))
  return args
}

function asset(dist, pathname, res) {
  let file, type
  if (pathname === '/' || pathname === '/index.html') {
    file = 'index.html'
    type = 'text/html'
  } else {
    const match = /^\/assets\/([A-Za-z0-9_-]{1,160}\.(js|css|svg))$/.exec(pathname)
    if (!match) return json(res, 404, { error: '页面不存在' })
    file = 'assets/' + match[1]
    type = types[match[2]]
  }
  const path = join(dist, file)
  const st = lstatSync(path, { throwIfNoEntry: false })
  if (!st?.isFile() || !inside(dist, realpathSync(path)) || st.size > 8 * 1024 ** 2)
    return json(res, 404, { error: '资源不存在' })
  const data = readFileSync(path)
  res.writeHead(200, { ...headers, 'Content-Type': type + '; charset=utf-8', 'Content-Length': data.length })
  res.end(data)
}

export async function start({
  port = 47631,
  folder = defaultFolder,
  dist = join(base, 'dist'),
  launch,
  pickKey = pickKeyFile,
} = {}) {
  requireValue(Number.isInteger(port) && port >= 0 && port <= 65535, '端口无效')
  requireValue(
    lstatSync(join(dist, 'index.html'), { throwIfNoEntry: false })?.isFile(),
    '请先运行 npm run build'
  )
  dist = realpathSync(resolve(dist))
  privateDirectory(folder)
  requireValue(!inside(dist, realpathSync(folder)))
  const db = new History(folder)
  const key = randomBytes(32).toString('base64url')
  let panel = null,
    owner = '',
    origin,
    activeDownload,
    picker,
    ticket = '',
    expires = 0,
    heartbeat,
    pending = 0,
    closing,
    stopping = false
  const emit = (event, data) => {
    if (!panel || panel.destroyed) return
    if (panel.writableLength > 1024 * 1024) {
      panel.destroy()
      return
    }
    panel.write(JSON.stringify({ event, data }) + '\n')
  }
  const session = new Session(db, emit, launch)
  function release() {
    const old = panel
    panel = null
    owner = ''
    activeDownload?.abort()
    picker?.abort()
    session.disconnect()
    clearInterval(heartbeat)
    old?.end()
  }
  async function call(op, args, signal) {
    switch (op) {
      case 'settings':
        return db.prefs
      case 'save_settings':
        requireValue(!session.alias || args.settings?.profiles?.includes(session.alias), '请先断开该服务器')
        db.update(args.settings)
        session.resubscribe()
        return db.prefs
      case 'connection':
        requireValue(!session.alias && db.target(args.alias), '请先断开并选择已保存的直连配置')
        return db.target(args.alias)
      case 'pick_key':
        requireValue(!session.alias && !picker, '请先断开服务器或关闭已打开的文件选择窗口')
        picker = new AbortController()
        try {
          return await pickKey(AbortSignal.any([picker.signal, signal]))
        } finally {
          picker = undefined
        }
      case 'save_connection':
        requireValue(!session.alias, '请先断开当前服务器')
        db.saveTarget(args.alias, directTarget(args.target), args.edit, args.automatic)
        return db.prefs
      case 'connect':
        return session.connect(args.alias)
      case 'disconnect':
        activeDownload?.abort()
        session.disconnect()
        return true
      case 'activity':
        session.activity(args)
        return true
      case 'unlock':
        return session.unlock(args.enabled)
      case 'request':
        return session.request(args.op, args.args, args.alias)
      case 'history':
        requireValue(db.prefs.profiles.includes(args.alias), '请先保存别名')
        return db.query(args.alias, args.minutes, signal)
      case 'download_backup': {
        requireValue(
          session.ready && session.alias === args.alias && session.unlocked && session.role === 'admin',
          '管理未解锁或没有下载权限'
        )
        requireValue(!activeDownload, '已有下载任务')
        activeDownload = new AbortController()
        try {
          return await download(
            folder,
            session,
            args.name,
            AbortSignal.any([activeDownload.signal, signal]),
            emit
          )
        } finally {
          activeDownload = null
        }
      }
      case 'cancel_download':
        activeDownload?.abort()
        return true
      default:
        throw new PublicError('未提供该操作')
    }
  }
  async function handle(req, res) {
    if (stopping) return json(res, 503, { error: '本机 Web 服务正在退出' })
    const url = req.url
    if (
      !origin ||
      req.headers.host !== origin.slice(7) ||
      req.headers.forwarded ||
      req.headers['x-forwarded-host'] ||
      req.headers['x-forwarded-for']
    )
      return json(res, 403, { error: '仅限本机直接访问' })
    if (req.method === 'GET') return asset(dist, url, res)
    const token = req.headers['x-fmm-session']
    const tab = req.headers['x-fmm-panel']
    const opening = url === '/api/authorize'
    const expected = opening ? ticket : key
    if (
      req.method !== 'POST' ||
      !/^\/api\/[a-z_]+$/.test(url) ||
      req.headers.origin !== origin ||
      (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') ||
      typeof token !== 'string' ||
      !/^[-\w]{43}$/.test(token) ||
      !expected ||
      (opening && Date.now() >= expires) ||
      !timingSafeEqual(Buffer.from(token), Buffer.from(expected)) ||
      typeof tab !== 'string' ||
      !/^[-\w]{16,64}$/.test(tab)
    )
      return json(res, 403, { error: '会话已过期，请在本机启动窗口按回车重新打开面板' })
    if (opening) {
      ticket = ''
      await body(req)
      return json(res, 200, { result: key })
    }
    const args = await body(req)
    const op = url.slice(5)
    if (op === 'events') {
      if (panel && !panel.destroyed)
        return json(res, 409, { error: '已有面板正在使用本机服务，请先关闭原标签页' })
      if (panel) release()
      panel = res
      owner = tab
      res.on('close', () => {
        if (panel === res) release()
      })
      res.writeHead(200, {
        ...headers,
        'Content-Type': 'application/x-ndjson; charset=utf-8',
        'X-Accel-Buffering': 'no',
      })
      emit('settings', db.prefs)
      heartbeat = setInterval(() => emit('heartbeat', Date.now()), 15000)
      return
    }
    if (tab !== owner || !panel || panel.destroyed) return json(res, 409, { error: '本机面板会话已结束' })
    if (op === 'shutdown') {
      requireValue(
        args.confirm === true && !session.alias && !pending && !activeDownload,
        '请先断开 SSH，并等本机请求完成'
      )
      stopping = true
      emit('stopped', null)
      res.once('close', () => void close())
      return json(res, 200, { result: true })
    }
    if (pending >= 16) return json(res, 429, { error: '本机服务繁忙' })
    const abort = new AbortController()
    res.on('close', () => {
      if (!res.writableEnded) abort.abort()
    })
    const stream = panel
    pending++
    try {
      const result = await call(op, args, abort.signal)
      requireValue(panel === stream, '会话已变更，请核对操作记录')
      json(res, 200, { result })
    } finally {
      pending--
    }
  }
  const server = createServer(
    { maxHeaderSize: 8192, headersTimeout: 10000, requestTimeout: 15000 },
    (req, res) => {
      handle(req, res).catch((e) => {
        if (res.headersSent) {
          res.destroy()
          return
        }
        json(res, 400, {
          error: e instanceof PublicError ? e.message : '请求未确认，请检查本机服务和操作记录',
        })
      })
    }
  )
  server.maxConnections = 32
  server.on('clientError', (_err, socket) => socket.destroy())
  try {
    await new Promise((ok, fail) => {
      server.once('error', fail)
      server.listen({ host: '127.0.0.1', port, exclusive: true }, ok)
    })
    const bound = server.address().port
    origin = 'http://127.0.0.1:' + bound
  } catch (e) {
    server.close()
    db.close()
    throw e
  }
  async function stop() {
    stopping = true
    release()
    const done = new Promise((ok) => server.close(ok))
    server.closeAllConnections()
    await done
    db.close()
  }
  function close() {
    return (closing ??= stop())
  }
  // Only the local launcher has access to this function. A public GET never grants
  // access, and the browser exchanges the short-lived fragment for a tab session.
  function launchUrl() {
    ticket = randomBytes(32).toString('base64url')
    expires = Date.now() + 60000
    return origin + '/#launch=' + ticket
  }
  return { origin, launchUrl, close, closed: new Promise((resolve) => server.once('close', resolve)) }
}
