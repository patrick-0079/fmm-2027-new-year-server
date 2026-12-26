import { useEffect, useMemo, useState } from 'react'
import {
  ArrowDownLeft,
  ArrowUpRight,
  UsersRound,
  Server,
  Download,
  Shield,
  Timer,
  ChartNoAxesCombined,
  HeartPulse,
} from 'lucide-react'
import { useApi } from './api'
import { Card, Metric, Badge, KV, More, Notice, Logs, Table } from './ui'
import { bytes, csv, duration, fmt, games, guardTone, label, summary, time, type Sample } from './model'
import Chart from './Chart'

const routes = { home: Overview, network: Network, history: History }
export default function Monitoring() {
  const { page } = useApi()
  const View = routes[page as keyof typeof routes]
  return <View />
}
const net = { rx: '接收', tx: '发送' }
const speed = (n?: number) => bytes(n, true)
const rangeLabels = ['15 分钟', '1 小时', '2 小时']
const ranges = [15, 60, 120]

function Overview() {
  const { s, o, samples, go, alerts, demo } = useApi()
  const [range, setRange] = useState(0)
  const [kind, setKind] = useState('flow')
  const rows = useMemo(
    () => samples.filter((x) => x.ts >= s.ts - ranges[range] * 60_000),
    [range, samples, s.ts]
  )
  const m = o.maintenance ?? {}
  const { online } = summary(samples)
  const plots = {
    flow: <Chart rows={rows} series={net} factor={1 / 1024} unit=" KiB/s" />,
    lag: <Chart rows={rows} series={{ p50: 'P50', p95: 'P95', p99: 'P99' }} unit=" ms" />,
    cpu: <Chart rows={rows} series={{ cpu: '游戏进程', hostCpu: '主机' }} unit="%" />,
    players: <Chart rows={rows} series={{ online: '在线', world: '小镇', viewers: '观战' }} unit=" 人" />,
  }
  const healthy = s.state === 'healthy' && !s.critical
  return (
    <>
      {s.missing?.length > 0 && <Notice tone="warn">部分指标缺失　{s.missing.join('、')}</Notice>}
      <div className="statusline">
        <Badge tone={healthy ? 'good' : s.critical ? 'danger' : 'warn'}>
          {s.critical ? '关键故障' : label(s.state ?? o.state)}
        </Badge>
        <span>
          <Server />
          {o.version || '版本未知'}
        </span>
        <span>
          运行{' '}
          {duration(
            s.startedAt
              ? (s.ts - s.startedAt) / 1000
              : o.uptime != null
                ? o.uptime + (demo ? 0 : (Date.now() - o.fetched) / 1000)
                : undefined
          )}
        </span>
        <span>重启 {fmt(o.restarts, ' 次')}</span>
        <button className="ghost right" onClick={() => go('protect')}>
          <Shield />
          {label(o.mode)}　{fmt(s.level) === '—' ? '—' : 'L' + s.level}
        </button>
      </div>
      <div className="metrics">
        <Metric
          caption="当前在线"
          icon={<UsersRound />}
          value={
            <>
              {fmt(s.online)}
              <em> / {s.capacity ?? o.capacity ?? '—'}</em>
            </>
          }
          note={'样本峰值 ' + fmt(online) + '　观战 ' + fmt(s.viewers)}
        />
        <Metric
          caption="进行中对局"
          icon={<ChartNoAxesCombined />}
          value={
            <>
              {fmt(s.active)}
              <em> 场</em>
            </>
          }
          note={'房间 ' + fmt(s.rooms) + '　机器人 ' + fmt(s.bots)}
        />
        <Metric
          caption="上行速率"
          icon={<ArrowUpRight />}
          tone="teal"
          value={speed(s.tx)}
          note={'下行 ' + speed(s.rx)}
        />
        <Metric
          caption="玩家延迟 P95"
          icon={<Timer />}
          tone={s.p95 > 200 ? 'warn' : ''}
          value={fmt(s.p95, ' ms')}
          note={'P99 ' + fmt(s.p99, ' ms') + '　慢连接 ' + fmt(s.slow)}
        />
      </div>
      <div className="grid dashboard">
        <Card
          title="近期趋势"
          right={
            <div className="seg">
              {ranges.map((v, i) => (
                <button key={v} className={range === i ? 'on' : ''} onClick={() => setRange(i)}>
                  {rangeLabels[i]}
                </button>
              ))}
            </div>
          }
        >
          <div className="tabs">
            {Object.entries({
              flow: '网卡流量 · KiB/s',
              lag: '玩家延迟 · ms',
              cpu: 'CPU · %',
              players: '在线人数',
            }).map(([k, v]) => (
              <button key={k} className={kind === k ? 'on' : ''} onClick={() => setKind(k)}>
                {v}
              </button>
            ))}
          </div>
          {plots[kind as keyof typeof plots]}
        </Card>
        <Card title="资源与保护" right={<More onClick={() => go('protect')}>详情</More>}>
          <Gauge title="主机 CPU" value={s.hostCpu} />
          <Gauge title="内存压力" value={o.pressure?.memory} />
          <Gauge title="网络压力" value={o.pressure?.network} />
          <Gauge
            title="存档队列"
            value={s.db == null ? undefined : (100 * s.db) / (o.db?.capacity ?? 1024)}
            text={fmt(s.db) + ' / ' + (o.db?.capacity ?? 1024)}
          />
          <KV data={{ 进程内存: bytes(s.rss), 磁盘可用: bytes(s.free) }} />
        </Card>
        <Card title="小游戏分布" right={<More onClick={() => go('rooms')}>房间管理</More>}>
          <Table
            head={['玩法', '房间', '进行中', '真人', '机器人', '观战']}
            rows={Object.entries(games).map(([key, title]) => {
              const g = o.gauges?.rooms?.[key] ?? {}
              return [
                title,
                ...(s.distribution?.[key] ?? [g.rooms, g.active, g.players, g.bots, g.spectators]),
              ]
            })}
          />
          <small>房间分布与压力采样于　{time(s.distribution ? s.ts : o.sample?.ts)}</small>
        </Card>
        <Card title="数据安全" right={<More onClick={() => go('backups')}>备份</More>}>
          <KV
            data={{
              最近备份: time(m.lastBackup, true),
              备份校验: <Health ok={m.backupOk} />,
              对局检查点: <Health ok={o.archive?.ok} />,
              写入等待: fmt(s.wait, ' ms'),
              'TLS 证书': label(m.certificate),
            }}
          />
        </Card>
        {alerts.length > 0 && (
          <Card title="最近告警" wide right={<More onClick={() => go('events')}>查看更多</More>}>
            <Logs rows={alerts.slice(0, 4)} />
          </Card>
        )}
      </div>
    </>
  )
}

function Health({ ok }: { ok?: boolean }) {
  return (
    <Badge tone={ok == null ? 'muted' : ok ? 'good' : 'danger'}>
      {ok == null ? '待核对' : ok ? '正常' : '异常'}
    </Badge>
  )
}

function Gauge({ title, value, text }: { title: string; value?: number; text?: string }) {
  return (
    <div className="gauge">
      <div>
        <span>{title}</span>
        <strong>{text ?? fmt(value, '%')}</strong>
      </div>
      <div>
        <i
          style={{
            width: Math.max(0, Math.min(100, value ?? 0)) + '%',
            background: value && value > 85 ? '#db7138' : undefined,
          }}
        />
      </div>
    </div>
  )
}

function Network() {
  const { s, o, samples, traffic } = useApi()
  const [windowMs, setWindow] = useState(15 * 60000)
  const recent = useMemo(() => samples.filter((row) => s.ts - row.ts < windowMs), [windowMs, samples, s.ts])
  const info = summary(recent)
  const avg = (total: number) => (info.networkMs ? speed((total * 1000) / info.networkMs) : '—')
  return (
    <>
      <div className="row">
        <span>主机收发包括其他进程和 SSH 流量</span>
        <select
          className="right"
          aria-label="网络时间范围"
          value={windowMs}
          onChange={(e) => setWindow(+e.target.value)}
        >
          {ranges.map((v, i) => (
            <option key={v} value={v * 60000}>
              {rangeLabels[i]}
            </option>
          ))}
        </select>
      </div>
      <div className="metrics">
        <Metric
          caption="下行 · 网卡接收"
          icon={<ArrowDownLeft />}
          value={speed(s.rx)}
          note={'平均 ' + avg(info.rx)}
        />
        <Metric
          caption="上行 · 网卡发送"
          icon={<ArrowUpRight />}
          value={speed(s.tx)}
          note={'平均 ' + avg(info.tx)}
          tone="teal"
        />
        <Metric
          caption="TCP 重传率"
          icon={<HeartPulse />}
          value={fmt(s.retrans, '%', 2)}
          note={'网卡丢包 ' + fmt(s.nicDrops)}
        />
        <Metric
          caption="发送队列"
          value={bytes(s.pending)}
          note={'消息 ' + fmt(s.queued) + '　慢连接 ' + fmt(s.slow)}
        />
      </div>
      <div className="grid">
        <Card title="主机与游戏 · KiB/s">
          <Chart
            rows={recent}
            series={{ ...net, wsRx: 'WS 接收', wsTx: 'WS 发送' }}
            factor={1 / 1024}
            unit=" KiB/s"
          />
        </Card>
        <Card title="玩家延迟 · ms">
          <Chart rows={recent} series={{ p50: 'P50', p95: 'P95', p99: 'P99' }} unit=" ms" />
        </Card>
        <Card title="时段流量">
          <KV
            data={{
              下行峰值: speed(info.rxPeak),
              上行峰值: speed(info.txPeak),
              累计接收: info.networkMs ? bytes(info.rx) : '—',
              累计发送: info.networkMs ? bytes(info.tx) : '—',
              已采样: duration(info.networkMs / 1000),
            }}
          />
        </Card>
        <Card title="WebSocket">
          <KV
            data={{
              游戏接收: speed(s.wsRx),
              游戏发送: speed(s.wsTx),
              压缩后体积占比: fmt(s.packed, '%'),
              本次异常关闭: fmt(s.unexpected),
              本次恢复: fmt(s.resume),
              发送溢出: fmt(s.drops),
            }}
          />
        </Card>
        <Card title="面板通信开销" wide>
          <div className="row totals">
            <span>连接开始 {time(traffic.since, true)}</span>
            <strong>接收 {bytes(traffic.rx)}</strong>
            <strong>发送 {bytes(traffic.tx)}</strong>
            <small>仅统计应用层有效载荷</small>
            <Badge tone={guardTone(s.level)}>网络压力 {fmt(o.pressure?.network, '%')}</Badge>
          </div>
          {traffic.samples > 0 && (
            <div className="row totals">
              <span>监控摘要 {traffic.samples} 次</span>
              <strong>平均每次 {bytes(traffic.summaryBytes / traffic.samples)}</strong>
              <span>累计摘要 {bytes(traffic.summaryBytes)}</span>
              <span>其他接收 {bytes(traffic.rx - traffic.summaryBytes)}</span>
              <small>摘要含首帧，其他接收包括概览、查询、告警与下载</small>
            </div>
          )}
        </Card>
      </div>
    </>
  )
}

function History() {
  const { history, rpc, output, hint, link, demo, ready } = useApi()
  const [minutes, setMinutes] = useState(1440)
  const [remote, setRemote] = useState(false)
  const [tick, setTick] = useState(0)
  const [rows, setRows] = useState<Sample[]>([])
  const [compare, setCompare] = useState<Sample[]>([])
  const [busy, setBusy] = useState(false)
  useEffect(() => {
    if (!ready) setRemote(false)
  }, [ready])
  useEffect(() => {
    let done = false
    setBusy(true)
    setRows([])
    setCompare([])
    const read = async () => {
      if (remote && ready) {
        const data = await rpc('history', { minutes: Math.min(minutes, 120) })
        if (!done) setRows(data.items || [])
      } else {
        const data = await history(minutes * (minutes > 10080 ? 1 : 2))
        if (done) return
        const boundary = (demo ? data.at(-1)?.ts || Date.now() : Date.now()) - minutes * 60000
        setRows(data.filter((row) => row.ts >= boundary))
        setCompare(data.filter((row) => row.ts < boundary))
      }
    }
    read()
      .catch((e) => !done && hint(String(e), true))
      .finally(() => !done && setBusy(false))
    return () => {
      done = true
    }
  }, [minutes, remote, tick, link.alias, ready])
  const exportReport = () => {
    const table = [
      [
        '时间戳(ms)',
        '北京时间',
        '窗口(ms)',
        '状态',
        '在线',
        '对局',
        '机器人',
        '观战',
        'CPU(%)',
        'RSS(B)',
        '接收(B/s)',
        '发送(B/s)',
        'P95(ms)',
        'P99(ms)',
        '异常断开',
        '保护',
        '存档队列',
        '网卡覆盖(ms)',
        '健康(ms)',
        ...Object.values(games).map((k) => k + '结算数'),
      ],
      ...rows.map((r) => [
        r.ts,
        time(r.ts, true),
        r.ms,
        r.state,
        r.online,
        r.active,
        r.bots,
        r.viewers,
        r.cpu,
        r.rss,
        r.rx,
        r.tx,
        r.p95,
        r.p99,
        r.unexpected,
        r.level,
        r.db,
        r.networkMs ?? (r.rx != null ? r.ms : 0),
        r.healthyMs ?? (r.state === 'healthy' ? r.ms : 0),
        ...Object.keys(games).map((k) => r[k + 'Done']),
      ]),
    ]
    output('fmm-history.csv', csv(table)).catch((e) => hint(String(e), true))
  }
  const comparison = (name: string, data: Sample[]) => {
    const info = summary(data)
    return [
      name,
      duration(info.total / 1000),
      fmt(info.online),
      info.networkMs ? bytes(info.rx) : '—',
      info.networkMs ? bytes(info.tx) : '—',
      fmt(info.drops),
      fmt(info.uptime, '%', 2),
    ]
  }
  return (
    <>
      <div className="row">
        <div className="seg">
          <button className={!remote ? 'on' : ''} onClick={() => setRemote(false)}>
            本机 SQLite
          </button>
          <button
            disabled={!ready}
            className={remote ? 'on' : ''}
            onClick={() => {
              setMinutes(120)
              setRemote(true)
            }}
          >
            服务器分钟汇总
          </button>
        </div>
        <select aria-label="历史报表时间范围" value={minutes} onChange={(e) => setMinutes(+e.target.value)}>
          {(remote ? [30, 60, 120] : [60, 120, 1440, 10080, 43200]).map((m) => (
            <option key={m} value={m}>
              {m < 60 ? m + ' 分钟' : m < 1440 ? m / 60 + ' 小时' : m / 1440 + ' 天'}
            </option>
          ))}
        </select>
        <button onClick={() => setTick(tick + 1)} disabled={busy}>
          {busy ? '读取中…' : '刷新报表'}
        </button>
        <button className="right" disabled={!rows.length} onClick={exportReport}>
          <Download />
          导出 CSV
        </button>
      </div>
      <Card title="时段对比" right={<small>仅计算有样本的时间，缺失区间保持空白</small>}>
        <Table
          head={['时段', '采样时长', '在线峰值', '接收流量', '发送流量', '异常断开', '健康占比']}
          rows={[
            ...(rows.length ? [comparison('选定时段', rows)] : []),
            ...(compare.length ? [comparison('上一时段', compare)] : []),
          ]}
        />
      </Card>
      <div className="grid">
        <Card title="在线与游戏">
          <Chart
            rows={rows}
            series={{ online: '在线', world: '小镇', active: '进行中对局', viewers: '观战' }}
          />
        </Card>
        <Card title="网卡流量 · KiB/s">
          <Chart rows={rows} series={net} factor={1 / 1024} unit=" KiB/s" />
        </Card>
        <Card title="CPU 使用率 · %">
          <Chart rows={rows} series={{ cpu: '游戏进程', hostCpu: '主机' }} unit="%" />
        </Card>
        <Card title="进程内存 · MiB">
          <Chart rows={rows} series={{ rss: '内存' }} factor={1 / 1048576} unit=" MiB" />
        </Card>
        <Card title="异常断开与慢连接">
          <Chart rows={rows} series={{ unexpected: '断开', slow: '慢连接' }} />
        </Card>
        <Card title="保护与入场等级">
          <Chart rows={rows} series={{ level: '世界', admission: '准入', disk: '磁盘' }} />
        </Card>
        <Card title="各玩法进行中对局">
          <Chart
            rows={rows}
            series={Object.fromEntries(Object.entries(games).map(([k, v]) => [k + 'Playing', v]))}
          />
        </Card>
        <Card title="对局结算" right={<small>仅统计有连续计数的区间</small>}>
          <Table
            head={['玩法', '进行中峰值', '完成局数']}
            rows={Object.entries(games).map(([k, v]) => {
              const active = rows.map((r) => r[k + 'Playing']).filter(Number.isFinite)
              const done = rows.map((r) => r[k + 'Done']).filter(Number.isFinite)
              return [
                v,
                active.length ? Math.max(...active) : '—',
                done.length ? done.reduce((sum, n) => sum + n, 0) : '—',
              ]
            })}
          />
        </Card>
      </div>
    </>
  )
}
