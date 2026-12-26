import { useEffect, useMemo, useRef, useState, Suspense, lazy } from 'react'
import {
  LayoutDashboard,
  ChartNoAxesCombined,
  Users,
  Table2,
  UserRoundCog,
  BellRing,
  ShieldCheck,
  DatabaseBackup,
  Megaphone,
  Sparkles,
  ServerCog,
  Settings2,
  Network,
  X,
  RefreshCw,
  Unplug,
  LockKeyhole,
  LockKeyholeOpen,
  Terminal,
  CirclePlay,
  Plus,
  Trash2,
  Activity,
  ChevronsUpDown,
  Menu,
  type LucideIcon,
} from 'lucide-react'
import { Context, useApi, pages, allow, invoke, listen, stream, pair, type Page, type Action } from './api'
import { label, roles, time, bytes, type Row, type Sample, type Settings, type Link } from './model'
import { Card, KV, Switch, Modal, Notice, Badge } from './ui'
import { Players, Accounts, Rooms } from './people'
import { Events, Protection, Backups, Operations, Service, Festival } from './operations'

const Monitoring = lazy(() => import('./monitoring'))
const initial: Settings = { profiles: [], interval: 10, notifications: false, background: true }
const groups: [string, [Page, LucideIcon][]][] = [
  [
    '实时监控',
    [
      ['home', LayoutDashboard],
      ['network', Network],
      ['history', ChartNoAxesCombined],
      ['events', BellRing],
    ],
  ],
  [
    '游戏管理',
    [
      ['players', Users],
      ['rooms', Table2],
      ['accounts', UserRoundCog],
      ['ops', Megaphone],
      ['festival', Sparkles],
    ],
  ],
  [
    '服务管理',
    [
      ['protect', ShieldCheck],
      ['backups', DatabaseBackup],
      ['service', ServerCog],
    ],
  ],
]
const routes = {
  home: Monitoring,
  network: Monitoring,
  history: Monitoring,
  players: Players,
  rooms: Rooms,
  accounts: Accounts,
  events: Events,
  protect: Protection,
  backups: Backups,
  ops: Operations,
  festival: Festival,
  service: Service,
  settings: Preferences,
}
type Prompt = {
  title: string
  risk: string
  danger: boolean
  run: () => Promise<Row>
  resolve: (v: Row | null) => void
}

export default function App() {
  const [page, setPage] = useState<Page>('settings')
  const [menu, setMenu] = useState(false)
  const menuButton = useRef<HTMLButtonElement>(null)
  const sidebar = useRef<HTMLElement>(null)
  function go(next: Page) {
    setMenu(false)
    setPage(next)
  }
  useEffect(() => {
    if (!menu) return
    sidebar.current?.querySelector<HTMLButtonElement>('button.selected,button:enabled')?.focus()
    const dismiss = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setMenu(false)
        menuButton.current?.focus()
      }
    }
    const wide = matchMedia('(min-width: 921px)')
    const close = () => {
      if (wide.matches) setMenu(false)
    }
    wide.addEventListener('change', close)
    window.addEventListener('keydown', dismiss)
    return () => {
      wide.removeEventListener('change', close)
      window.removeEventListener('keydown', dismiss)
    }
  }, [menu])
  const [settings, setSettings] = useState(initial)
  const [paired, setPaired] = useState(false)
  const [stopped, setStopped] = useState(false)
  const notify = useRef(false)
  const [link, setLink] = useState<Link>({ state: 'disconnected', alias: '' })
  const [samples, setSamples] = useState<Sample[]>([])
  const [alerts, setAlerts] = useState<Row[]>([])
  const [overview, setOverview] = useState<Row>({})
  const [effective, setEffective] = useState(0)
  const [idle, setIdle] = useState(false)
  const [traffic, setTraffic] = useState<Row>({})
  const [progress, setProgress] = useState<Row>({})
  const [prompt, setPrompt] = useState<Prompt | null>(null)
  const [typed, setTyped] = useState('')
  const [busy, setBusy] = useState(false)
  const [sheet, setSheet] = useState<{ title: string; content: React.ReactNode } | null>(null)
  const [notice, setNotice] = useState({ message: '', bad: false })
  const [enabled, unlock] = useState(false)
  const [now, setNow] = useState(Date.now)
  const [demo, setDemo] = useState(false)
  const preview = useRef<typeof import('./demo') | null>(null)
  const epoch = useRef(0)
  const pending = useRef(false)
  const scheduled = useRef<number[]>([])
  const alias = useRef('')
  const active = useRef(false)
  const toast = useRef<number>(0)
  const ask = useRef<Prompt | null>(null)
  const hint = (message: string, bad = false) => {
    setNotice({ message, bad })
    clearTimeout(toast.current)
    if (!bad) toast.current = window.setTimeout(() => setNotice({ message: '', bad: false }), 5000)
  }
  const ready = link.state === 'connected' && !!overview.role
  const offlineReport = page === 'history' && !ready && paired && !!link.alias
  const s: Sample = samples.at(-1) ?? overview.sample ?? {}
  const o = useMemo(() => {
    if (s.state && s.state !== 'healthy') {
      return {
        ...overview,
        state: s.state,
        uptime: undefined,
        controls: {},
        gauges: {},
        pressure: {},
        db: {},
        service: {},
        archive: {},
        maintenance: {},
      }
    }
    if (!s.controls) return overview
    return {
      ...overview,
      state: s.state,
      controls: s.controls,
      capacity: s.capacity,
      pressure: s.pressure,
      mode: s.mode,
      service: { ...overview.service, observed: s.observed },
      archive: { ...overview.archive, ok: s.archiveOk },
      gauges: {
        ...overview.gauges,
        dirty: s.dirty,
        rooms: { ...overview.gauges?.rooms, recovery: s.recovery },
      },
      db: { ...overview.db, verified: s.verified },
      maintenance: {
        ...overview.maintenance,
        lastBackup: s.lastBackup,
        backupOk: s.backupOk,
        certificate: s.certificate,
      },
    }
  }, [overview, s])
  const can = (op: string) => ready && allow(o.role, op)
  const canWrite = ready && enabled && o.role !== 'viewer' && !demo
  const overlay = (title: string, content: React.ReactNode) => setSheet({ title, content })
  function accept(sample?: Sample) {
    if (!sample?.ts) return
    setSamples((old) => [...old.filter((v) => v.ts < sample.ts).slice(-719), sample])
  }
  function showOverview(overview: Row) {
    setOverview({ ...overview, fetched: Date.now() })
    accept(overview.sample)
  }
  function reset() {
    epoch.current++
    scheduled.current.forEach(window.clearTimeout)
    scheduled.current = []
    active.current = false
    setOverview({})
    setSamples([])
    setAlerts([])
    setTraffic({})
    setProgress({})
    setEffective(0)
    unlock(false)
    setSheet(null)
    setPrompt(null)
    ask.current?.resolve(null)
    ask.current = null
    setTyped('')
    setNotice({ message: '', bad: false })
  }
  useEffect(() => {
    const clock = window.setInterval(() => setNow(Date.now()), 1000)
    const off = [
      listen('stopped', () => {
        reset()
        setSettings(initial)
        setStopped(true)
      }),
      listen<Settings>('settings', ({ payload }) => {
        setSettings(payload)
        setPaired(true)
        notify.current = payload.notifications
        hint('')
      }),
      listen<string>('lost', ({ payload }) => {
        setSettings(initial)
        setPaired(false)
        if (!preview.current) {
          reset()
          alias.current = ''
          go('settings')
          setLink({ state: 'disconnected', alias: '' })
          hint(payload, true)
        }
      }),
      listen('lock', () => {
        unlock(false)
        setSheet(null)
        setPrompt(null)
        ask.current?.resolve(null)
        ask.current = null
        setTyped('')
      }),
      listen<Link>('link', ({ payload: next }) => {
        if (preview.current || (next.alias && next.alias !== alias.current)) return
        if (next.state === 'offline' || next.state === 'disconnected') reset()
        setLink(next)
      }),
      listen<Row>('overview', ({ payload }) => {
        if (!preview.current && alias.current) {
          active.current = true
          showOverview(payload)
        }
      }),
      listen<number>('interval', ({ payload }) => setEffective(payload)),
      listen<Sample>('sample', ({ payload }) => {
        if (!preview.current && active.current) accept(payload)
      }),
      listen<Row>('alert', ({ payload }) => {
        if (preview.current) return
        setAlerts((old) => [payload, ...old].slice(0, 200))
        if (notify.current && 'Notification' in window && Notification.permission === 'granted') {
          try {
            new Notification('芙芙的跨年夜 · 运维控制台', {
              body: payload.level === 'resolved' ? '监控状态已恢复' : '服务出现告警，请查看运维面板',
            })
          } catch {}
        }
      }),
      listen<Row>('traffic', ({ payload }) => {
        if (!preview.current) setTraffic(payload)
      }),
      listen<Row>('progress', ({ payload }) => setProgress(payload)),
    ]
    const close = stream()
    return () => {
      close()
      clearInterval(clock)
      off.forEach((fn) => fn.then((remove) => remove()))
    }
  }, [])
  useEffect(() => {
    if (!paired || !ready || demo) return
    let last = Date.now(),
      reported = 0,
      sleeping = false
    const update = (next: boolean, force = false) => {
      if (!force && sleeping === next) return
      sleeping = next
      setIdle(next)
      if (next || document.hidden) {
        unlock(false)
        setSheet(null)
        setPrompt(null)
        ask.current?.resolve(null)
        ask.current = null
        setTyped('')
      }
      reported = last
      void invoke('activity', {
        idle: next,
        hidden: document.hidden,
        inactiveMs: Math.max(0, Date.now() - last),
      }).catch(() => hint('自动调频失败，请检查连接', true))
    }
    const activity = () => {
      last = Date.now()
      update(false)
    }
    const visibility = () => {
      if (!document.hidden) last = Date.now()
      update(document.hidden && sleeping, true)
    }
    visibility()
    document.addEventListener('visibilitychange', visibility)
    const inputs = ['pointermove', 'pointerdown', 'wheel', 'keydown', 'focus']
    inputs.forEach((name) => window.addEventListener(name, activity, { passive: true }))
    // Report activity only on loopback. The service independently locks idle sessions if the tab is suspended.
    const timer = window.setInterval(() => {
      update(
        Date.now() - last >= 600000,
        last - reported >= 30000 || (last > reported && Date.now() - last >= 30000)
      )
    }, 5000)
    return () => {
      inputs.forEach((name) => window.removeEventListener(name, activity))
      clearInterval(timer)
      document.removeEventListener('visibilitychange', visibility)
      setIdle(false)
    }
  }, [ready, demo, link.alias, paired])
  useEffect(() => {
    if (!ready || demo) return
    const token = epoch.current
    history(120)
      .then((rows) => {
        if (token !== epoch.current) return
        setSamples((old) => [...rows.filter((s) => s.ts < (old[0]?.ts ?? Infinity)), ...old].slice(-720))
      })
      .catch((e) => hint('读取本地历史失败 ' + String(e), true))
  }, [ready, demo, link.alias])
  async function save(next: Settings) {
    try {
      if (!paired) return
      if (next.notifications && !settings.notifications) {
        if (!('Notification' in window) || (await Notification.requestPermission()) !== 'granted')
          throw Error('浏览器未授予通知权限')
      }
      await invoke('save_settings', { settings: next })
      notify.current = next.notifications
      setSettings(next)
    } catch (e) {
      hint(String(e), true)
    }
  }
  async function connect(name: string, offline = false) {
    if (pending.current || (!offline && !paired)) return
    preview.current = null
    pending.current = true
    reset()
    const token = epoch.current
    alias.current = name
    setDemo(offline)
    setLink({ state: 'connecting', alias: name })
    try {
      if (offline) preview.current = await import('./demo')
      const data = preview.current ? preview.current.overview : await invoke<Row>('connect', { alias: name })
      if (token !== epoch.current) return
      if (offline) setSamples(preview.current!.samples)
      active.current = true
      showOverview(data)
      setLink({ state: 'connected', alias: name })
      go('home')
    } catch (e) {
      if (token === epoch.current) setLink({ state: 'disconnected', alias: name, message: String(e) })
      hint(String(e), true)
    } finally {
      pending.current = false
    }
  }
  function openReport(name: string) {
    if (link.state !== 'disconnected' || !settings.profiles.includes(name)) return
    setLink({ state: 'disconnected', alias: name })
    go('history')
  }
  async function disconnect() {
    reset()
    alias.current = ''
    if (!preview.current && paired) {
      try {
        await invoke('disconnect')
      } catch (e) {
        hint(String(e), true)
      }
    }
    preview.current = null
    setDemo(false)
    setLink({ state: 'disconnected', alias: '' })
    go('settings')
  }
  async function rpc(op: string, args: Row = {}) {
    if (!active.current || !can(op)) throw Error('未连接或操作未获授权')
    const token = epoch.current
    const result = preview.current
      ? preview.current.query(op, args)
      : await invoke<Row>('request', { op, args, alias: alias.current })
    if (token !== epoch.current) throw Error('连接已变更，操作结果未知，请核对审计记录')
    return result
  }
  async function refresh() {
    try {
      showOverview(await rpc('overview'))
    } catch (e) {
      hint(String(e), true)
    }
  }
  async function history(minutes: number) {
    if (preview.current) return preview.current.samples
    const rows = await invoke<{ items: Sample[] }>('history', { alias: link.alias, minutes })
    return rows.items
  }
  async function output(name: string, text: string) {
    const link = document.createElement('a')
    link.href = URL.createObjectURL(new Blob([text], { type: 'text/csv;charset=utf-8' }))
    link.download = name
    link.click()
    setTimeout(() => URL.revokeObjectURL(link.href), 1000)
  }
  const act: Action = async (title, risk, op, args = {}, danger = false) => {
    if (!canWrite || !can(op) || ask.current || !active.current) {
      hint('操作已锁定或当前角色未获授权', true)
      return null
    }
    return new Promise((resolve) => {
      const run = async () => {
        if (args.batch) {
          const results = []
          for (const row of args.batch) {
            if (!ask.current || !active.current) break
            try {
              const r = await rpc('account', { ...row, action: 'add', confirm: true })
              results.push({ ...row, ...r })
            } catch (e) {
              results.push({ ...row, message: String(e) })
              break
            }
          }
          return {
            results,
            message: '已处理 ' + results.length + ' / ' + args.batch.length + ' 条，遇到异常时已停止',
          }
        }
        return rpc(op, { ...args, confirm: true })
      }
      ask.current = { title, risk, run, resolve, danger }
      setTyped('')
      setPrompt(ask.current)
    })
  }
  function cancel() {
    ask.current?.resolve(null)
    ask.current = null
    setPrompt(null)
  }
  async function confirm() {
    const task = ask.current
    if (!task || busy) return
    const token = epoch.current
    setBusy(true)
    try {
      const data = await task.run()
      if (token !== epoch.current) return
      hint(data.message ?? (data.accepted ? '已受理，等待服务端确认' : '操作成功'))
      task.resolve(data)
      scheduled.current.push(window.setTimeout(refresh, data.accepted ? 1600 : 300))
      if (data.accepted) scheduled.current.push(window.setTimeout(refresh, 7500))
    } catch (e) {
      hint(String(e), true)
      task.resolve(null)
    } finally {
      setBusy(false)
      if (ask.current === task) {
        setPrompt(null)
        ask.current = null
      }
    }
  }
  const Route = routes[page]
  const visible = ready || page === 'settings' || offlineReport
  const realInterval = effective || settings.interval
  if (stopped)
    return (
      <div className="empty">
        <Unplug />
        <h3>本机 Web 服务已停止</h3>
        <p>可以关闭此标签页。下次运行 npm start 后，请重新打开本机授权入口。</p>
      </div>
    )
  return (
    <Context.Provider
      value={{
        page,
        go,
        s,
        samples,
        o,
        demo,
        link,
        ready,
        can,
        canWrite,
        unlock,
        settings,
        save,
        connect,
        disconnect,
        rpc,
        act,
        alerts,
        traffic,
        progress,
        history,
        output,
        hint,
        overlay,
        refresh,
        openReport,
        idle,
        paired,
      }}
    >
      <div className="layout">
        {menu && <button className="shade" onClick={() => setMenu(false)} aria-label="收起导航" />}
        <aside id="navigation" ref={sidebar} className={menu ? 'expanded' : ''}>
          <div className="brand">
            <div className="mark">
              <Sparkles />
            </div>
            <div>
              芙芙<span>运维控制台</span>
            </div>
          </div>
          {groups.map(([title, items]) => (
            <nav key={title}>
              <small>{title}</small>
              {items.map(([key, Icon]) => (
                <button
                  key={key}
                  disabled={!ready && !(key === 'history' && paired && link.alias)}
                  className={key === page && visible ? 'selected' : ''}
                  onClick={() => go(key)}
                >
                  <Icon />
                  {pages[key]}
                  {key === 'events' && alerts.length > 0 && <b>{alerts.length}</b>}
                </button>
              ))}
            </nav>
          ))}
          <nav className="bottom">
            <button onClick={() => go('settings')} className={page === 'settings' ? 'selected' : ''}>
              <Settings2 />
              连接与偏好
            </button>
          </nav>
        </aside>
        <main inert={menu}>
          <div className="top">
            <button
              ref={menuButton}
              className="menuToggle"
              onClick={() => setMenu(true)}
              aria-label="打开导航"
              aria-controls="navigation"
              aria-expanded={menu}
            >
              <Menu />
            </button>
            <button className="alias" title={link.alias} onClick={() => go('settings')}>
              <Terminal />
              <span>{link.alias || '选择服务器'}</span>
              <ChevronsUpDown />
            </button>
            <Badge tone={demo ? 'warn' : ready ? 'good' : 'muted'}>
              {demo ? '离线演示' : label(link.state)}
            </Badge>
            {ready && <small>{roles[o.role] ?? o.role}</small>}
            <span className="spacer" />
            <small className="clock">北京时间　{time(now, true)}</small>
            {ready && (
              <button
                className={canWrite ? 'red' : ''}
                disabled={demo || o.role === 'viewer'}
                onClick={async () => {
                  const token = epoch.current
                  try {
                    const value = await invoke<boolean>('unlock', { enabled: !enabled })
                    if (token === epoch.current && !document.hidden) unlock(value)
                  } catch (e) {
                    unlock(false)
                    hint(String(e), true)
                  }
                }}
              >
                {canWrite ? <LockKeyholeOpen /> : <LockKeyhole />}
                {canWrite ? '管理已解锁' : '只读模式'}
              </button>
            )}
            {link.state !== 'disconnected' && (
              <button onClick={disconnect} title="断开连接">
                <Unplug />
                断开
              </button>
            )}
          </div>
          <div className="body" key={page + link.alias}>
            <div className="title">
              <h1>{pages[visible ? page : 'settings']}</h1>
              {offlineReport && <small>当前未连接，仅查询本机历史</small>}
              {ready && (
                <>
                  <small>
                    {demo
                      ? '合成样本 · 无网络请求'
                      : '采样于 ' +
                        time(s.ts) +
                        '　·　摘要间隔 ' +
                        realInterval +
                        ' 秒' +
                        (idle ? ' · 空闲' : '')}
                  </small>
                  <button className="right" onClick={refresh}>
                    <RefreshCw />
                    刷新概览
                  </button>
                </>
              )}
            </div>
            {notice.message && (
              <div role="status" className={'toast ' + (notice.bad ? 'danger' : 'good')}>
                {notice.message}
                <button aria-label="关闭提示" onClick={() => setNotice({ message: '', bad: false })}>
                  <X />
                </button>
              </div>
            )}
            {ready && !demo && now - s.ts > Math.max(20000, realInterval * 2500) && (
              <Notice tone="warn">采样已过期或主机时钟不同步，请核对连接及服务状态。</Notice>
            )}
            {ready && alerts[0] && page !== 'events' && now - alerts[0].ts < 30000 && (
              <Notice tone="warn">
                <BellRing />
                {alerts[0].message}
                <button className="right" onClick={() => go('events')}>
                  查看告警
                </button>
              </Notice>
            )}
            <Suspense fallback={<div className="empty">正在载入本地视图</div>}>
              {visible ? <Route /> : <Preferences />}
            </Suspense>
          </div>
        </main>
      </div>
      {sheet && (
        <Modal title={sheet.title} close={() => setSheet(null)}>
          {sheet.content}
        </Modal>
      )}
      {prompt && (
        <Modal title={prompt.title} close={cancel} busy={busy}>
          <Notice tone={prompt.danger ? 'danger' : 'warn'}>{prompt.risk}</Notice>
          <p>
            目标服务器 <strong>{link.alias}</strong>
          </p>
          {prompt.danger && (
            <label>
              输入「确认」继续
              <input autoFocus autoComplete="off" value={typed} onChange={(e) => setTyped(e.target.value)} />
            </label>
          )}
          <footer>
            <button disabled={busy} onClick={cancel}>
              取消
            </button>
            <button
              className={prompt.danger ? 'destructive' : 'primary'}
              disabled={busy || (prompt.danger && typed !== '确认')}
              onClick={confirm}
            >
              {busy ? '处理中…' : '确认执行'}
            </button>
          </footer>
        </Modal>
      )}
    </Context.Provider>
  )
}

function Preferences() {
  const { settings, save, connect, link, ready, traffic, demo, openReport, paired, hint } = useApi()
  const [name, setName] = useState('')
  const [quit, setQuit] = useState(false)
  const valid = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(name) && !settings.profiles.includes(name)
  const idle = link.state === 'disconnected'
  return (
    <div className="grid prefs">
      <Card wide className="intro">
        <div>
          <h2>芙芙 · 运维控制台</h2>
          <p>使用本机 OpenSSH 配置中的别名与密钥。连接仅访问授权的 fmm-ops 接口。</p>
        </div>
        <Activity />
      </Card>
      <Card title="SSH 配置" right={<Badge tone={ready ? 'good' : 'muted'}>{label(link.state)}</Badge>}>
        {!paired && (
          <>
            <Notice>当前可查看离线演示。使用本机授权入口后，即可管理 SSH 连接。</Notice>
            <p>打开本机授权入口，或在下方选择该文件。文件只在浏览器内读取，请勿分享。</p>
            <code className="entryPath">
              {/Windows/i.test(navigator.userAgent)
                ? '%LOCALAPPDATA%\\fmm-ops-web\\'
                : '~/.local/state/fmm-ops-web/'}
              {location.port === '47631' ? 'open.html' : 'open-' + location.port + '.html'}
            </code>
            <label>
              本机授权文件
              <input
                type="file"
                accept=".html"
                onChange={(e) => {
                  const file = e.target.files?.[0]
                  if (file) pair(file).catch((err) => hint(String(err), true))
                }}
              />
            </label>
          </>
        )}
        {link.message && <Notice tone="danger">{link.message}</Notice>}
        {settings.profiles.map((alias) => (
          <div className="profile" key={alias}>
            <Terminal />
            <strong>{alias}</strong>
            <button className="right" disabled={!idle} onClick={() => openReport(alias)}>
              本机报表
            </button>
            <button className="primary" disabled={!idle} onClick={() => connect(alias)}>
              连接
            </button>
            <button
              aria-label="移除别名"
              disabled={link.alias === alias && !idle}
              onClick={() => save({ ...settings, profiles: settings.profiles.filter((v) => v !== alias) })}
            >
              <Trash2 />
            </button>
          </div>
        ))}
        {paired && (
          <form
            className="row"
            onSubmit={(e) => {
              e.preventDefault()
              if (!valid) return
              save({ ...settings, profiles: [...settings.profiles, name] })
              setName('')
            }}
          >
            <input
              className="grow"
              value={name}
              placeholder="本地 SSH 别名"
              aria-label="本地 SSH 别名"
              maxLength={63}
              onChange={(e) => setName(e.target.value.trim())}
            />
            <button disabled={!valid}>
              <Plus />
              保存别名
            </button>
          </form>
        )}
        <p>首次使用请先在系统中核验服务器指纹，确认密钥可用。此处不保存密码或私钥。</p>
        <button disabled={!idle || demo} onClick={() => connect('离线示例', true)}>
          <CirclePlay />
          查看离线演示
        </button>
      </Card>
      <Card title="本地偏好">
        <KV
          data={{
            摘要频率: (
              <select
                aria-label="摘要频率"
                disabled={!paired}
                value={settings.interval}
                onChange={(e) => save({ ...settings, interval: +e.target.value })}
              >
                {[2, 10, 60, 120].map((n, i) => (
                  <option key={n} value={n}>
                    {['实时', '标准', '低频', '节能'][i]} · {n} 秒
                  </option>
                ))}
              </select>
            ),
            后台节能: (
              <Switch
                name="后台节能"
                disabled={!paired}
                value={settings.background}
                onChange={(background) => save({ ...settings, background })}
              />
            ),
            浏览器告警通知: (
              <Switch
                name="浏览器告警通知"
                disabled={!paired}
                value={settings.notifications}
                onChange={(notifications) => save({ ...settings, notifications })}
              />
            ),
            面板已接收: bytes(traffic.rx),
            面板已发送: bytes(traffic.tx),
          }}
        />
        <p>
          仅统计本次连接的应用数据。切换到后台时锁定管理，开启节能后间隔至少 60 秒。闲置 10 分钟改为 120
          秒，告警变化仍即时上报。
        </p>
        {paired && !demo && idle && (
          <footer>
            <button onClick={() => setQuit(true)}>
              <Unplug />
              停止本机 Web 服务
            </button>
          </footer>
        )}
        {quit && paired && idle && (
          <Modal title="停止本机 Web 服务" close={() => setQuit(false)}>
            <p>仅关闭这台电脑的面板服务。远端游戏和运维服务继续运行。下次使用需重新运行 npm start。</p>
            <footer>
              <button onClick={() => setQuit(false)}>取消</button>
              <button
                className="destructive"
                onClick={async () => {
                  setQuit(false)
                  try {
                    await invoke('shutdown', { confirm: true })
                  } catch (e) {
                    hint(String(e), true)
                  }
                }}
              >
                确认停止本机服务
              </button>
            </footer>
          </Modal>
        )}
      </Card>
    </div>
  )
}
