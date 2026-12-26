import { useEffect, useState } from 'react'
import {
  BellRing,
  Download,
  FileCheck2,
  Filter,
  Megaphone,
  RotateCcw,
  Shield,
  Timer,
  Users,
  Zap,
} from 'lucide-react'
import { invoke, useApi, useList } from './api'
import { Badge, Card, KV, Logs, Metric, Modal, Notice, Refresh, Require, Switch, Table } from './ui'
import { bytes, controls, csv, duration, fmt, guardTone, label, read, summary, time, type Row } from './model'

const categories = {
  audit: '审计',
  security: '安全',
  incident: '故障',
  recovery: '恢复',
  storage: '存档',
  limit: '保护',
  metrics: '指标',
  game: '游戏',
}
export function Events() {
  const { can, alerts } = useApi()
  const [tab, setTab] = useState('events')
  const [input, setInput] = useState<Row>({ minutes: 60 })
  const [args, setArgs] = useState<Row>({ minutes: 60 })
  const list = useList(tab, tab === 'logs' ? args : {})
  const update = (k: string, v: string) => setInput({ ...input, [k]: v })
  return (
    <>
      <div className="row">
        <div className="seg">
          {Object.entries({ events: '保护事件', logs: '服务器日志', audit: '管理审计' }).map(([k, v]) => (
            <button key={k} disabled={!can(k)} className={tab === k ? 'on' : ''} onClick={() => setTab(k)}>
              {v}
            </button>
          ))}
        </div>
        <span className="spacer" />
        <Refresh list={list} />
      </div>
      {tab === 'events' && (
        <Card title="本次连接告警" right={<BellRing />}>
          <Logs rows={alerts} />
        </Card>
      )}
      {tab === 'logs' && (
        <Card title="按需检索" right={<small>每次最多返回 100 条近期记录</small>}>
          <form
            className="filters"
            onSubmit={(e) => {
              e.preventDefault()
              setArgs({
                minutes: +input.minutes,
                level: input.level,
                category: input.category,
                event: input.event,
                player: input.player ? +input.player : undefined,
                room: input.room ? +input.room : undefined,
              })
              list.refresh()
            }}
          >
            <label>
              时间范围
              <select value={input.minutes} onChange={(e) => update('minutes', e.target.value)}>
                {[5, 15, 60, 720, 1440, 10080].map((n) => (
                  <option key={n} value={n}>
                    {n < 60 ? n + ' 分钟' : n < 1440 ? n / 60 + ' 小时' : n / 1440 + ' 天'}
                  </option>
                ))}
              </select>
            </label>
            <label>
              分类
              <select onChange={(e) => update('category', e.target.value)} value={input.category ?? ''}>
                <option value="">全部</option>
                {Object.entries(categories).map(([k, v]) => (
                  <option key={k} value={k}>
                    {v}
                  </option>
                ))}
              </select>
            </label>
            <label>
              等级
              <select onChange={(e) => update('level', e.target.value)} value={input.level ?? ''}>
                <option value="">全部</option>
                {['CRITICAL', 'ERROR', 'WARN', 'AUDIT', 'INFO', 'DEBUG', 'TRACE'].map((v) => (
                  <option key={v}>{v}</option>
                ))}
              </select>
            </label>
            <label>
              事件前缀
              <input
                maxLength={50}
                value={input.event ?? ''}
                onChange={(e) => update('event', e.target.value)}
              />
            </label>
            <label>
              角色编号
              <input
                type="number"
                min="1"
                max="768"
                value={input.player ?? ''}
                onChange={(e) => update('player', e.target.value)}
              />
            </label>
            <label>
              房间编号
              <input
                type="number"
                min="1"
                value={input.room ?? ''}
                onChange={(e) => update('room', e.target.value)}
              />
            </label>
            <button className="primary" disabled={list.busy}>
              <Filter />
              筛选
            </button>
          </form>
        </Card>
      )}
      <Card
        title={tab === 'audit' ? '操作记录' : tab === 'logs' ? '日志摘要' : '最近保护变化'}
        right={<small>北京时间</small>}
      >
        <Logs rows={list.items} error={list.error} />
      </Card>
    </>
  )
}

const effects = [
  '按正常频率运行',
  '降低大厅与观战频率',
  '新开房预算 80%，限制换装与烟花',
  '新开房预算 50%，加强限流',
  '暂停新开房及部分互动',
  '冻结并视压力终止对局',
]
const protectionAxes: Row = {
  cpu: 'CPU',
  memory: '内存',
  network: '网络',
  disk: '磁盘',
  fd: '文件描述符',
  database: '存档',
  safe: '连续启动保护',
  lateness: '调度延迟',
}
export function Protection() {
  const { s, o, canWrite, can, act } = useApi()
  const [mode, setMode] = useState('auto')
  const f = o.service ?? {},
    p = o.pressure ?? {}
  return (
    <>
      <div className="metrics">
        {Object.entries({ level: '世界等级', admission: '准入等级', disk: '磁盘等级' }).map(([k, v]) => (
          <Metric
            key={k}
            caption={v}
            icon={<Shield />}
            value={s[k] == null ? '—' : 'L' + s[k]}
            tone={guardTone(s[k])}
            note={k === 'level' ? effects[s[k]] : '按对应压力独立保护'}
          />
        ))}
        <Metric caption="策略" value={label(o.mode)} note={'采样于 ' + time(s.ts)} />
      </div>
      <div className="grid">
        <Card title="触发维度">
          <Table
            head={['资源', '压力', '观测等级']}
            rows={Object.entries(protectionAxes).map(([k, v]) => [
              v,
              fmt(p[k], '%'),
              f.observed?.[k] != null ? <Badge tone={guardTone(f.observed[k])}>L{f.observed[k]}</Badge> : '—',
            ])}
          />
        </Card>
        <Card title="运行策略" right={<Badge tone={guardTone(s.level)}>{label(o.mode)}</Badge>}>
          <label>
            策略模式
            <select
              value={mode}
              onChange={(e) => setMode(e.target.value)}
              disabled={!canWrite || !can('protect')}
            >
              <option value="auto">自动保护</option>
              <option value="observe">仅观察</option>
              {effects.map((_, i) => (
                <option value={String(i)} key={i}>
                  强制 L{i}
                </option>
              ))}
            </select>
          </label>
          <Notice tone={mode === 'auto' ? '' : 'warn'}>
            {mode === 'auto'
              ? '持续健康后逐级退出保护。'
              : mode === 'observe'
                ? '仅观测资源压力，核心鉴权、存档和断线保护继续生效。'
                : effects[+mode]}
          </Notice>
          <footer>
            <button
              disabled={!canWrite || !can('recover')}
              onClick={() =>
                act('健康复核', '请求检查服务健康与证书，健康时可提前退出连续重启保护。', 'recover')
              }
            >
              请求健康复核
            </button>
            <button
              disabled={!canWrite || !can('protect')}
              className={mode === '5' ? 'destructive' : 'primary'}
              onClick={() =>
                act(
                  '应用保护策略',
                  mode === '5'
                    ? '强制 L5 可能终止未完成的对局。'
                    : '本次进程将切换到 ' +
                        (label(mode) == mode ? 'L' + mode : label(mode)) +
                        '。请核对后续观测结果。',
                  'protect',
                  { mode },
                  mode !== 'auto'
                )
              }
            >
              应用策略
            </button>
          </footer>
          <KV
            data={{
              写入暂停: o.db?.writePause,
              等待复核: fmt(o.db?.unverifiedMs, ' ms'),
              工作线程故障: o.worker?.fault || '无',
              缺失采样: s.missing?.join('、') || '无',
            }}
          />
        </Card>
        <Card wide title="预设保护行为" right={<small>以服务端实际策略为准</small>}>
          <Table
            head={['等级', '主要影响', '默认恢复线', '持续健康时间']}
            rows={effects.map((text, i) => [
              <Badge tone={guardTone(i)}>L{i}</Badge>,
              text,
              ['—', '65%', '75%', '80%', '85%', '88%'][i],
              ['—', '90 秒', '60 秒', '60 秒', '45 秒', '30 秒'][i],
            ])}
          />
        </Card>
      </div>
    </>
  )
}

export function Backups() {
  const { s, o, can, canWrite, act, rpc, hint, link, progress, demo } = useApi()
  const list = useList('backups')
  const [busy, setBusy] = useState('')
  const [candidate, setCandidate] = useState<Row | null>(null)
  const [requestedAt, setRequestedAt] = useState<number | null>(null)
  const db = o.db ?? {},
    m = o.maintenance ?? {},
    io = o.host?.io ?? {}
  useEffect(() => {
    if (!canWrite) setCandidate(null)
  }, [canWrite])
  useEffect(() => {
    if (requestedAt !== null && m.backupOk && m.lastBackup > requestedAt) {
      setRequestedAt(null)
      list.refresh()
    }
  }, [m.lastBackup, m.backupOk, requestedAt])
  const verify = async (name: string) => {
    setBusy(name)
    try {
      const r = await rpc('check', { name })
      hint(r.message)
    } catch (e) {
      hint(String(e), true)
    } finally {
      setBusy('')
      list.refresh()
    }
  }
  const download = async (name: string) => {
    setCandidate(null)
    if (demo || !canWrite || !can('backup.read')) return
    setBusy(name)
    try {
      hint(await invoke<string>('download_backup', { name, alias: link.alias }))
    } catch (e) {
      hint(String(e), true)
    } finally {
      setBusy('')
    }
  }
  const create = async () => {
    const answer = await act(
      '创建服务器备份',
      '由独立维护线程在服务器本地写入并校验备份，不会自动下载。',
      'backup'
    )
    if (answer) setRequestedAt(m.lastBackup ?? 0)
  }
  return (
    <>
      <div className="grid">
        <Card title="主存档与写入队列">
          <KV
            data={{
              队列: fmt(s.db) + ' / ' + (db.capacity ?? '—'),
              最长等待: fmt(s.wait, ' ms'),
              在途写入: fmt(db.inFlightMs, ' ms'),
              权限复核: db.verified,
              未保存进度: fmt(o.gauges?.dirty),
              数据库: bytes(io.dbBytes),
              '主库 WAL': bytes(io.dbWal),
              '检查点 WAL': bytes(io.recoveryWal),
              磁盘可用: bytes(s.free),
            }}
          />
        </Card>
        <Card title="自动备份与恢复">
          <KV
            data={{
              最近备份: time(m.lastBackup, true),
              校验通过: m.backupOk,
              大小: bytes(m.backupBytes),
              耗时: fmt(m.backupMs, ' ms'),
              检查点健康: o.archive?.ok,
              待恢复房间: o.gauges?.rooms?.recovery?.pendingRooms,
              待重连玩家: o.gauges?.rooms?.recovery?.missingPlayers,
            }}
          />
        </Card>
      </div>
      <Require op="backups">
        <Card
          title="服务器备份"
          right={
            <div className="actions">
              <Refresh list={list} />
              <button className="primary" disabled={!canWrite} onClick={create}>
                创建备份
              </button>
            </div>
          }
        >
          <small>下载包含敏感存档。核对摘要后保存至本机服务的私有 downloads 目录，不经过浏览器缓存。</small>
          {progress.size > 0 && (
            <div className="row">
              <progress max={progress.size} value={progress.offset} />
              {bytes(progress.offset)} / {bytes(progress.size)}
              <button onClick={() => invoke('cancel_download').catch((e) => hint(String(e), true))}>
                取消下载
              </button>
            </div>
          )}
          {candidate && canWrite && (
            <Modal title="下载服务器备份" close={() => setCandidate(null)}>
              <Notice tone="warn">
                此文件包含账号与玩家数据。下载使用 SSH 带宽，请妥善保管，仅在本机私有目录中使用。
              </Notice>
              <KV data={{ 目标服务器: link.alias, 文件: candidate.name, 原始大小: bytes(candidate.size) }} />
              <footer>
                <button onClick={() => setCandidate(null)}>取消</button>
                <button className="primary" onClick={() => download(candidate.name)}>
                  确认下载
                </button>
              </footer>
            </Modal>
          )}
          <Table
            error={list.error}
            head={['创建时间', '文件', '大小', '本次校验', '操作']}
            rows={list.items.map((r) => [
              time(r.ts, true),
              <code>{r.name}</code>,
              bytes(r.size),
              r.verified == null ? '未检查' : r.verified ? '通过' : '异常',
              <div className="actions">
                <button disabled={!!busy || demo} onClick={() => verify(r.name)}>
                  <FileCheck2 />
                  校验
                </button>
                <button
                  disabled={!!busy || !!progress.size || !can('backup.read') || !canWrite || demo}
                  onClick={() => setCandidate(r)}
                >
                  <Download />
                  下载
                </button>
                <button
                  className="red"
                  disabled={
                    !!busy || !canWrite || !can('restore') || !r.verified || o.units?.game !== 'inactive'
                  }
                  onClick={() =>
                    act(
                      '离线恢复',
                      '当前存档将由 ' +
                        r.name +
                        ' 替换，之后的进度会丢失。现有主库和恢复文件将单独保留，服务不会自动启动。',
                      'restore',
                      { name: r.name },
                      true
                    )
                  }
                >
                  恢复
                </button>
              </div>,
            ])}
          />
        </Card>
      </Require>
    </>
  )
}

export function Operations() {
  const { o, canWrite, act } = useApi()
  const [text, setText] = useState('')
  const [at, setAt] = useState('')
  const [minutes, setMinutes] = useState(10)
  const [capacity, setCapacity] = useState(o.capacity ?? 80)
  const jobs = useList('jobs')
  const when = at ? Date.parse(at + ':00+08:00') : 0
  const notify = async () => {
    const data = await act(
      at ? '定时公告' : '发送全服公告',
      (at ? time(when, true) + ' 将发送' : '立即发送') + '「' + text + '」',
      'broadcast',
      { text, at: when }
    )
    if (data) {
      setText('')
      setAt('')
      jobs.refresh()
    }
  }
  return (
    <Require op="controls">
      <div className="grid">
        <Card title="全服公告" right={<Megaphone />}>
          <textarea
            rows={4}
            maxLength={160}
            placeholder="输入一行公告，在线玩家会在游戏中看到"
            aria-label="公告内容"
            value={text}
            onChange={(e) => setText(e.target.value)}
          />
          <label>
            定时发送 · 北京时间，留空立即发送
            <input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} />
          </label>
          <footer>
            <small>{text.length} / 160</small>
            <button
              disabled={!canWrite || !text.trim() || /[\r\n]/.test(text) || (!!at && !(when > Date.now()))}
              className="primary right"
              onClick={notify}
            >
              {at ? '加入排期' : '发送公告'}
            </button>
          </footer>
        </Card>
        <Card title="维护倒计时" right={<Timer />}>
          <p>现在向在线玩家发送倒计时，到时仅关闭新入场和新开房。现有对局可继续，等待结束后再停服。</p>
          <label>
            分钟数
            <input
              type="number"
              min={1}
              max={1440}
              value={minutes}
              onChange={(e) => setMinutes(+e.target.value)}
            />
          </label>
          <footer>
            <button
              disabled={!canWrite || !Number.isInteger(minutes) || minutes < 1 || minutes > 1440}
              onClick={async () => {
                if (
                  await act(
                    '安排维护',
                    '立即发公告，' + minutes + ' 分钟后关闭入场与开房。',
                    'maintenance',
                    { minutes },
                    true
                  )
                )
                  jobs.refresh()
              }}
            >
              开始倒计时
            </button>
          </footer>
        </Card>
        <Card title="准入与玩法" wide right={<small>运行时开关 · 重启后恢复启动配置</small>}>
          <div className="switches">
            {Object.entries(controls).map(([k, title]) => (
              <div key={k}>
                <span>{title}</span>
                {o.controls?.[k] == null ? (
                  '未提供'
                ) : (
                  <Switch
                    value={o.controls[k]}
                    name={title}
                    disabled={!canWrite}
                    onChange={(enabled) =>
                      act(
                        (enabled ? '开启' : '关闭') + title,
                        '将更改当前进程的 ' + title + ' 开关。已有对局将继续。',
                        'controls',
                        { [k]: enabled }
                      )
                    }
                  />
                )}
              </div>
            ))}
          </div>
          <div className="row">
            <Users />
            在线上限
            <input
              aria-label="在线人数上限"
              type="number"
              min={1}
              max={100}
              value={capacity}
              onChange={(e) => setCapacity(+e.target.value)}
            />
            <button
              disabled={
                !canWrite ||
                capacity === o.capacity ||
                !Number.isInteger(capacity) ||
                capacity < 1 ||
                capacity > 100
              }
              onClick={() =>
                act('调整在线上限', '将本次运行上限设置为 ' + capacity + ' 人。', 'controls', { capacity })
              }
            >
              调整上限
            </button>
          </div>
        </Card>
        <Card title="待执行任务" wide right={<Refresh list={jobs} />}>
          <Table
            error={jobs.error}
            head={['执行时间', '类型', '内容', '操作']}
            rows={jobs.items.map((j) => [
              time(j.ts, true),
              ({ broadcast: '公告', maintenance: '维护', unban: '解除封禁' } as Row)[j.action],
              j.text || '#' + j.player,
              j.action === 'unban' ? (
                '账号页管理'
              ) : (
                <button
                  disabled={!canWrite}
                  onClick={async () => {
                    if (await act('取消排期', '已发送的公告不会撤回。', 'cancel', { id: j.id }))
                      jobs.refresh()
                  }}
                >
                  取消排期
                </button>
              ),
            ])}
          />
        </Card>
      </div>
    </Require>
  )
}

const actions: Row = { start: '启动', reload: '重载证书', stop: '优雅停服', restart: '重启' }
export function Service() {
  const { s, o, can, canWrite, act, go } = useApi()
  const versions = useList('versions')
  const permitted = (action: string) => versions.result.actions?.includes(action) === true
  const units = o.units ?? {}
  const gates = o.controls ?? {}
  const checks: Row = {
    已关闭新入场: gates.login === false,
    已关闭新开房: gates.rooms === false,
    玩家已离场: s.online === 0,
    房间和恢复席位已清空:
      s.rooms === 0 && o.gauges?.rooms?.recovery?.pendingRooms === 0 && !o.gauges?.rooms?.recovery?.eligible,
    存档已排空: s.db === 0 && s.wait === 0 && o.gauges?.dirty === 0 && o.db?.verified,
    一小时内有效备份: o.maintenance?.backupOk && s.ts - o.maintenance?.lastBackup < 3600000,
    处于跨年保护时段外: s.ts <= midnight - 900000 || s.ts >= midnight + 180000,
  }
  const safe = Object.values(checks).every(Boolean)
  const run = (action: string) =>
    act(
      actions[action] + '游戏服务',
      '主机将执行「' + actions[action] + '」。停服和重启前会再次复核玩家、对局与存档状态。',
      'service',
      { action },
      true
    )
  return (
    <>
      <div className="grid">
        <Card title="服务进程" right={<small>概览快照 {time(o.sample?.ts)}</small>}>
          <KV
            data={{
              'fmm-game': label(units.game),
              'fmm-watch': label(units.watch),
              'fmm-ops': label(units.ops),
              程序版本: o.version,
              运行时长: duration(o.uptime),
              重启次数: fmt(o.restarts),
              'TLS 证书': label(o.maintenance?.certificate),
            }}
          />
          <footer>
            {Object.keys(actions).map((k) => (
              <button
                key={k}
                className={['stop', 'restart'].includes(k) ? 'red' : ''}
                disabled={
                  !canWrite ||
                  !can('service') ||
                  !permitted(k) ||
                  (k === 'start'
                    ? !['inactive', 'failed'].includes(units.game)
                    : k === 'reload'
                      ? units.game !== 'active'
                      : !safe)
                }
                onClick={() => run(k)}
              >
                {actions[k]}
              </button>
            ))}
          </footer>
        </Card>
        <Card
          title="停服前检查"
          right={
            <button className="ghost" onClick={() => go('ops')}>
              维护倒计时
            </button>
          }
        >
          <KV
            data={Object.fromEntries(
              Object.entries(checks).map(([k, v]) => [
                k,
                <Badge tone={v ? 'good' : 'warn'}>{v ? '已满足' : '待核对'}</Badge>,
              ])
            )}
          />
        </Card>
        <Card title="主机与线程" wide>
          <div className="row totals">
            <span>磁盘读 {bytes(o.host?.io?.readBytes)}</span>
            <span>写 {bytes(o.host?.io?.writtenBytes)}</span>
            <span>
              文件描述符 {fmt(o.host?.fd?.used)} / {fmt(o.host?.fd?.limit)}
            </span>
            <span>日志队列 {fmt(o.log?.depth)}</span>
          </div>
          <Table
            head={['线程角色', 'CPU', '排队耗时']}
            rows={(o.host?.cpu?.threads ?? []).map((r: Row) => [
              r.role,
              fmt(r.cpuPct, '%'),
              fmt(r.queueUs, ' µs'),
            ])}
          />
        </Card>
        <Require op="versions">
          <Card title="预核验程序版本" wide right={<Refresh list={versions} />}>
            <Notice>
              需主机单独授权。仅在停服后切换已经核验的本机程序。切换不会自动还原存档或启动服务。
            </Notice>
            <Table
              error={versions.error}
              head={['版本', '状态', '校验', '操作']}
              rows={versions.items.map((v) => [
                v.name,
                v.current ? '当前' : v.previous ? '上一版' : '可选',
                v.verified ? '通过' : '待核对',
                <div className="actions">
                  {['deploy', 'rollback'].map((action) => (
                    <button
                      key={action}
                      disabled={
                        !canWrite ||
                        !can('release') ||
                        !permitted(action) ||
                        !v.verified ||
                        v.current ||
                        units.game !== 'inactive' ||
                        (action === 'rollback' && !v.previous)
                      }
                      onClick={async () => {
                        if (
                          await act(
                            action === 'rollback' ? '回退上一版' : '程序切换',
                            '已停止的游戏将切换到 ' + v.name + '，请确认已保留完整离线备份及配套数据。',
                            'release',
                            { name: v.name, action },
                            true
                          )
                        )
                          versions.refresh()
                      }}
                    >
                      {action === 'deploy' ? '切换版本' : '回退上一版'}
                    </button>
                  ))}
                </div>,
              ])}
            />
          </Card>
        </Require>
      </div>
    </>
  )
}

const schedule: [number, string, string][] = [
  [-900, 'health', '专项检查'],
  [-600, 'certificates', '检查证书'],
  [-300, 'backup', '跨年前备份'],
  [-180, 'pause', '暂停小游戏'],
  [-60, 'priority-clock', '优先对时'],
  [0, 'fireworks', '零点烟花'],
  [60, 'gradual', '逐步恢复'],
  [120, 'resume', '玩家恢复确认'],
]
const midnight = Date.parse('2027-01-01T00:00:00+08:00')
export function Festival() {
  const { s, o, demo, samples, history, output, hint } = useApi()
  const [clock, setClock] = useState(Date.now)
  useEffect(() => {
    const t = setInterval(() => setClock(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])
  const ts = demo ? s.ts : clock + (o.sample?.ts - o.fetched || 0)
  const delta = (midnight - ts) / 1000
  const info = summary(samples)
  const recovery = o.gauges?.rooms?.recovery ?? {}
  const index = schedule.findIndex((x) => x[1] === s.festival)
  const report = async () => {
    try {
      const rows = (await history(44640)).filter(
        (s) => s.ts >= midnight - 3600000 && s.ts <= midnight + 3600000
      )
      if (!rows.length) {
        hint('本机暂无跨年时段的样本', true)
        return
      }
      const stats = summary(rows)
      await output(
        'fmm-2027.csv',
        csv([
          ['跨年报告', '在线峰值', '接收字节', '发送字节', '异常断开', '健康占比(%)'],
          ['23时至次日1时', stats.online, stats.rx, stats.tx, stats.drops, stats.uptime],
          ['北京时间', '阶段', '在线人数', '对局', '观战', 'P99(ms)', '异常断开', '保护等级'],
          ...rows.map((r) => [
            time(r.ts, true),
            r.festival,
            r.online,
            r.active,
            r.viewers,
            r.p99,
            r.unexpected,
            r.level,
          ]),
        ])
      )
    } catch (e) {
      hint(String(e), true)
    }
  }
  return (
    <>
      <div className="festival">
        <div>
          <small>2027 · 北京时间</small>
          <h2>
            {delta >= 0 ? '距零点 ' : '跨年后 '}
            {duration(Math.abs(delta))}
          </h2>
          <span>
            {time(ts, true)}　{demo ? '演示时间' : '依据最近概览估算'}　
            {index >= 0 ? schedule[index][2] : '等待专项检查'}
          </span>
        </div>
        <button onClick={report}>
          <Download />
          导出跨年报告
        </button>
      </div>
      <div className="metrics">
        <Metric caption="在线峰值" value={fmt(info.online)} icon={<Users />} />
        <Metric caption="发送峰值" value={bytes(info.txPeak, true)} icon={<Zap />} />
        <Metric
          caption="小游戏状态"
          value={s.paused == null ? '未知' : s.paused ? '暂停中' : '开放'}
          icon={<Timer />}
        />
        <Metric
          caption="等待恢复"
          value={fmt(recovery.pendingRooms, ' 间')}
          note={'待重连 ' + fmt(recovery.missingPlayers, ' 人')}
          icon={<RotateCcw />}
        />
      </div>
      <div className="grid dashboard">
        <Card title="跨年时间表">
          <Table
            head={['北京时间', '计划', '进度']}
            rows={schedule.map(([n, , title], i) => [
              time(midnight + n * 1000),
              title,
              <Badge tone={i === index ? 'good' : 'muted'}>
                {i === index
                  ? '最近上报'
                  : i < index
                    ? '阶段已过'
                    : ts > midnight + n * 1000
                      ? '待核对'
                      : '计划中'}
              </Badge>,
            ])}
          />
        </Card>
        <Card title="值守检查">
          <KV
            data={{
              最近备份: time(o.maintenance?.lastBackup, true),
              校验通过: o.maintenance?.backupOk,
              证书状态: label(o.maintenance?.certificate),
              检查点: o.archive?.ok,
              时钟偏差估计: demo ? '—' : fmt(o.sample?.ts - o.fetched, ' ms'),
              当前延迟: fmt(s.p95, ' ms'),
              保护: read(s.level),
              恢复截止: recovery.until ? time(recovery.until, true) : '—',
            }}
          />
          <small>时间差包含网络延迟与采样间隔。阶段上报仅表示已到计划节点，备份等结果需分别核对。</small>
        </Card>
      </div>
    </>
  )
}
