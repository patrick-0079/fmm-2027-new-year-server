import { useState } from 'react'
import {
  Download,
  Filter,
  Search,
  LockKeyhole,
  Send,
  ChevronLeft,
  ChevronRight,
  Upload,
  UserPlus,
  ArrowDownWideNarrow,
} from 'lucide-react'
import { useApi, useList } from './api'
import { Badge, Card, KV, Logs, Notice, Refresh, Require, Table } from './ui'
import { bytes, csv, duration, fmt, games, label, read, readAccounts, time, type Row } from './model'

const perks: Row = { cow: '奶牛套装', starlight: '星光特效' }
const perkNames = (p: string[] = []) => p.map((x) => perks[x] || x).join('、') || '无'

function PlayerInfo({ p }: { p: Row }) {
  const { canWrite, act, rpc, hint } = useApi()
  const [text, setText] = useState('')
  const [recent, setRecent] = useState<Row[] | null>(null)
  const [loading, setLoading] = useState(false)
  async function connections() {
    setLoading(true)
    try {
      const r = await rpc('logs', { player: p.id, limit: 100, minutes: 1440 })
      setRecent(
        r.items
          .filter((item: Row) => ['login.ok', 'ws.open', 'ws.close', 'auth.logout'].includes(item.event))
          .slice(0, 15)
      )
    } catch (e) {
      hint(String(e), true)
    } finally {
      setLoading(false)
    }
  }
  const score =
    p.scores && typeof p.scores === 'object'
      ? Object.entries(p.scores)
          .map(([k, v]) => label(k) + ' ' + read(v))
          .join(' · ')
      : read(p.scores)
  return (
    <>
      <KV
        data={{
          角色编号: p.id,
          当前场景: p.scene,
          在线时长: duration(p.onlineSec),
          往返延迟: fmt(p.ping, ' ms'),
          装扮: p.outfit,
          权益: perkNames(p.perks),
          [p.game === 'snow' ? '本场胜局' : '本桌积分']: score,
          重连次数: fmt(p.resumes),
          收集进度:
            Object.entries(p.progress ?? {})
              .map(([k, v]) => k + ' ' + v)
              .join('、') || '暂无进度',
          消息排队: fmt(p.queued),
          待发送: bytes(p.pending),
          本次收发: bytes(p.rx) + ' / ' + bytes(p.tx),
        }}
      />
      <label>
        发送私人通知
        <textarea
          maxLength={160}
          value={text}
          placeholder="最多 160 个字符"
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <footer>
        <button disabled={loading} onClick={connections}>
          {loading ? '读取中…' : '近期连接记录'}
        </button>
        <button
          className="primary"
          disabled={!canWrite || !text.trim()}
          onClick={async () => {
            if (
              await act('向指定玩家发通知', p.name + ' 将看到「' + text + '」', 'broadcast', {
                player: p.id,
                text,
              })
            )
              setText('')
          }}
        >
          <Send />
          发送通知
        </button>
      </footer>
      {recent && (
        <>
          <small>最近 24 小时可用日志，最多显示 15 条</small>
          <Logs rows={recent} />
        </>
      )}
    </>
  )
}
export function Players() {
  const api = useApi()
  const [live, setLive] = useState(false)
  const list = useList('players', {}, live ? 30 : 0)
  const [query, setQuery] = useState('')
  const [sort, setSort] = useState('id')
  const items = list.items
    .filter((p) => (p.name + ' ' + p.id + ' ' + p.scene).toLowerCase().includes(query.trim().toLowerCase()))
    .sort((a, b) => (sort === 'id' ? a.id - b.id : (b[sort] ?? 0) - (a[sort] ?? 0)))
  async function details(p: Row) {
    try {
      const info = await api.rpc('player', { id: p.id })
      if (info.generation !== p.generation) throw Error('玩家会话已变化，请刷新')
      api.overlay(p.name + ' · 角色详情', <PlayerInfo p={info} />)
    } catch (e) {
      api.hint(String(e), true)
    }
  }
  return (
    <Require op="players">
      <div className="row">
        <label className="field">
          <Search />
          <input
            type="search"
            placeholder="昵称、编号或场景"
            aria-label="查找在线玩家"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
          />
        </label>
        <ArrowDownWideNarrow />
        <select aria-label="玩家排序" value={sort} onChange={(e) => setSort(e.target.value)}>
          {Object.entries({
            id: '编号',
            onlineSec: '在线时长',
            ping: '延迟',
            tx: '下行流量',
            rx: '上行流量',
            pending: '积压字节',
          }).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
        <label className="row right">
          <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
          自动刷新 · ≥30 秒
        </label>
        <Refresh list={list} />
      </div>
      {live && list.paused && <Notice tone="warn">当前暂停自动读取名单，仍可按需刷新。</Notice>}
      <Card title={'在线名单 · ' + items.length} right={<small>流量按本次会话累计</small>}>
        <Table
          error={list.error}
          empty="当前没有匹配的在线玩家"
          head={['玩家', '所在位置', '在线时长', '延迟', '上行 / 下行', '发送积压', '重连', '操作']}
          rows={items.map((p) => [
            <button className="text" onClick={() => details(p)}>
              {p.name} <small>#{p.id}</small>
            </button>,
            <>
              {p.scene}
              {p.room != null && (
                <small className="block">
                  {label(p.game)} #{p.room}
                  {p.watch ? ' · 观战' : ''}
                </small>
              )}
            </>,
            duration(p.onlineSec),
            <Badge tone={p.ping == null ? 'muted' : p.ping > 200 ? 'warn' : 'good'}>
              {fmt(p.ping, ' ms')}
            </Badge>,
            bytes(p.rx) + ' / ' + bytes(p.tx),
            bytes(p.pending),
            p.resumes,
            <div className="actions">
              <button onClick={() => details(p)}>详情</button>
              <button
                className="red"
                disabled={!api.canWrite}
                onClick={async () => {
                  if (
                    await api.act(
                      '断开当前会话',
                      '将断开 ' + p.name + ' 的连接，可能影响正在进行的对局。',
                      'kick',
                      { id: p.id, generation: p.generation },
                      true
                    )
                  )
                    list.refresh()
                }}
              >
                下线
              </button>
            </div>,
          ])}
        />
      </Card>
    </Require>
  )
}

export function Rooms() {
  const { act, canWrite, overlay } = useApi()
  const [live, setLive] = useState(false)
  const list = useList('rooms', {}, live ? 30 : 0)
  const [kind, setKind] = useState('')
  const [sort, setSort] = useState('id')
  const items = list.items
    .filter((r) => !kind || r.game === kind)
    .sort((a, b) => (sort === 'id' ? a.id - b.id : (b[sort] ?? 0) - (a[sort] ?? 0)))
  async function run(r: Row, action: string) {
    const remove = action === 'void' || action === 'dissolve'
    const title = ({ pause: '暂停', resume: '恢复', dissolve: '解散', void: '按无效局结束' } as Row)[action]
    if (
      await act(
        title + ' · ' + label(r.game) + ' #' + r.id,
        remove
          ? '将移出全体成员和观众。当前局不会结算胜负，无法撤销。'
          : '仅改变本局的管理员暂停状态。全局停表与恢复等待仍然有效。',
        'room',
        { game: r.game, id: r.id, action },
        remove
      )
    )
      list.refresh()
  }
  return (
    <Require op="rooms">
      <div className="row">
        <div className="seg">
          {Object.entries({ '': '全部玩法', ...games }).map(([k, v]) => (
            <button key={k} className={k === kind ? 'on' : ''} onClick={() => setKind(k)}>
              {v}
            </button>
          ))}
        </div>
        <Filter className="right" />
        <select aria-label="房间排序" value={sort} onChange={(e) => setSort(e.target.value)}>
          {Object.entries({
            id: '房间编号',
            seconds: '存在时长',
            idleSec: '未操作时长',
            tx: '累计发送量',
            computeUs: '计算耗时',
            broadcastUs: '广播耗时',
          }).map(([k, v]) => (
            <option value={k} key={k}>
              {v}
            </option>
          ))}
        </select>
        <Refresh list={list} />
      </div>
      <Card
        title={'房间列表 · ' + items.length}
        right={
          <label className="row">
            <input type="checkbox" checked={live} onChange={(e) => setLive(e.target.checked)} />
            自动刷新 · ≥30 秒
          </label>
        }
      >
        {live && list.paused && <Notice tone="warn">当前暂停自动读取房间，仍可按需刷新。</Notice>}
        <small>活跃房间超过 3 分钟未收到有效操作时提示复核</small>
        <Table
          error={list.error}
          empty="当前没有房间"
          head={['玩法 / 编号', '阶段', '真人 / 机器人 / 观战', '持续时长', '最近操作', '累计发送', '管理']}
          rows={items.map((r) => {
            const stalled = r.active && !r.paused && !r.recovering && !r.globalPause && r.idleSec > 180
            return [
              <>
                {label(r.game)} #{r.id}
                {r.private && <LockKeyhole className="tiny" />}
              </>,
              <Badge tone={stalled || r.paused ? 'warn' : r.active ? 'good' : 'muted'}>
                {stalled ? '需复核' : r.phase}
              </Badge>,
              [r.players, r.bots, r.viewers].join(' / '),
              duration(r.seconds),
              duration(r.idleSec),
              bytes(r.tx),
              <div className="actions">
                <button
                  onClick={() =>
                    overlay(
                      label(r.game) + ' #' + r.id,
                      <KV
                        data={{
                          阶段: r.phase,
                          局数: r.round,
                          步骤: r.step,
                          真人编号: r.members?.join('、') || '无',
                          离线玩家: r.away,
                          保留席位: r.waiting,
                          待恢复: r.recovering,
                          全局停表: r.globalPause,
                          管理员暂停: r.paused,
                          累计计算耗时: fmt(r.computeUs == null ? undefined : r.computeUs / 1000, ' ms'),
                          累计广播耗时: fmt(r.broadcastUs == null ? undefined : r.broadcastUs / 1000, ' ms'),
                          累计接收: bytes(r.rx),
                          累计发送: bytes(r.tx),
                        }}
                      />
                    )
                  }
                >
                  详情
                </button>
                <button
                  disabled={!canWrite || r.recovering}
                  onClick={() => run(r, r.paused ? 'resume' : 'pause')}
                >
                  {r.paused ? '恢复' : '暂停'}
                </button>
                <button
                  className="red"
                  disabled={!canWrite || r.recovering}
                  onClick={() => run(r, r.active ? 'void' : 'dissolve')}
                >
                  {r.active ? '结束' : '解散'}
                </button>
              </div>,
            ]
          })}
        />
      </Card>
      <Card title="各玩法的房间流量" right={<small>仅统计仍在列表中的房间，自房间创建起累计</small>}>
        <Table
          head={['玩法', '房间', '接收', '发送', '计算耗时', '广播耗时']}
          rows={Object.entries(games).map(([game, title]) => {
            const matches = list.items.filter((r) => r.game === game)
            const sum = (key: string) => matches.reduce((total, r) => total + (r[key] ?? 0), 0)
            return [
              title,
              matches.length,
              bytes(sum('rx')),
              bytes(sum('tx')),
              fmt(sum('computeUs') / 1000, ' ms'),
              fmt(sum('broadcastUs') / 1000, ' ms'),
            ]
          })}
        />
      </Card>
    </Require>
  )
}

function AccountEditor({ r, refresh }: { r: Row; refresh: () => void }) {
  const { o, canWrite, act, overlay } = useApi()
  const [minutes, setMinutes] = useState(30)
  const [row, setRow] = useState(r)
  const change = async (title: string, action: string, perk?: string) => {
    const ban = action === 'ban' || action === 'unban'
    const clear = action === 'clear-progress'
    const answer = await act(
      title + ' · ' + r.name,
      clear
        ? '角色进度将永久清除，无法撤销。'
        : (action === 'ban' ? '将停用 ' + minutes + ' 分钟。' : '') +
            '权限或密码变更可能中断现有会话和对局。',
      ban ? action : 'account',
      ban ? { id: r.id, minutes, job: row.banId } : { account: r.account, action, perk },
      clear || !perk
    )
    if (!answer) return
    refresh()
    if (answer.password) {
      overlay(
        '新密码 · 仅显示一次',
        <>
          <Notice tone="warn">请私下保存，关闭后无法再次查看。</Notice>
          <code className="secret">{answer.password}</code>
        </>
      )
    } else if (perk) {
      setRow({
        ...row,
        bannedUntil: null,
        banId: null,
        perks: action === 'grant' ? [...row.perks, perk] : row.perks.filter((k: string) => k !== perk),
      })
    } else if (['enable', 'disable', 'ban', 'unban'].includes(action)) {
      setRow({
        ...row,
        enabled: action === 'enable' || action === 'unban',
        bannedUntil: answer.until,
        banId: answer.job,
      })
    }
  }
  return (
    <>
      <KV
        data={{
          编号: r.id,
          账号: r.account,
          当前状态: row.enabled ? '启用' : row.banId ? '临时封禁' : '长期停用',
          预计解封: time(row.bannedUntil, true),
        }}
      />
      {row.banId && <Notice tone="warn">更改密码或权限会使定时解封失效，请另行核对账号状态。</Notice>}
      <div className="row">
        {Object.entries(perks).map(([key, title]) => {
          const has = row.perks.includes(key)
          const text = (has ? '撤回' : '发放') + title
          return (
            <button
              key={key}
              disabled={!canWrite}
              onClick={() => change(text, has ? 'revoke' : 'grant', key)}
            >
              {text}
            </button>
          )
        })}
      </div>
      <div className="row">
        <button disabled={!canWrite} onClick={() => change('重置密码', 'reset')}>
          重置密码
        </button>
        {row.banId ? (
          <button disabled={!canWrite} onClick={() => change('改为长期停用', 'disable')}>
            改为长期停用
          </button>
        ) : (
          <button
            disabled={!canWrite}
            onClick={() => change(row.enabled ? '停用账号' : '启用账号', row.enabled ? 'disable' : 'enable')}
          >
            {row.enabled ? '停用账号' : '启用账号'}
          </button>
        )}
        {o.role === 'admin' && (
          <button
            disabled={!canWrite}
            className="red right"
            onClick={() => change('清除进度', 'clear-progress')}
          >
            清除进度
          </button>
        )}
      </div>
      {row.enabled && (
        <div className="row">
          <input
            aria-label="封禁分钟数"
            type="number"
            min={1}
            max={43200}
            value={minutes}
            onChange={(e) => setMinutes(+e.target.value)}
          />
          <span>分钟</span>
          <button
            disabled={!canWrite || !Number.isInteger(minutes) || minutes < 1 || minutes > 43200}
            onClick={() => change('临时封禁', 'ban')}
          >
            临时封禁
          </button>
        </div>
      )}
      {row.banId && (
        <footer>
          <button disabled={!canWrite} onClick={() => change('解除临时封禁', 'unban')}>
            解除临时封禁
          </button>
        </footer>
      )}
    </>
  )
}

function Import({ refresh }: { refresh: () => void }) {
  const { act, canWrite, overlay, hint } = useApi()
  const [text, setText] = useState('')
  const [error, setError] = useState('')
  let records: Row[] = [],
    problem = ''
  try {
    if (text) records = readAccounts(text)
  } catch (e) {
    problem = String(e)
  }
  const create = async () => {
    const answer = await act(
      '创建 ' + records.length + ' 个账号',
      '按预览顺序逐个创建。失败时停止，已创建的账号将保留，密码只显示一次。',
      'account',
      { batch: records },
      records.length > 1
    )
    if (!answer) return
    refresh()
    overlay(
      '开户结果',
      <>
        <Notice tone="warn">只显示一次，请私下保存。关闭后无法再次查看。</Notice>
        <Table
          head={['账号', '昵称', '结果 / 临时密码']}
          rows={answer.results.map((v: Row) => [
            v.account,
            v.name,
            v.password ? <code className="secret">{v.password}</code> : v.message,
          ])}
        />
      </>
    )
    hint(answer.message)
  }
  return (
    <>
      <label>
        账号和昵称，每行一组
        <input
          type="file"
          accept=".csv,.tsv,.txt"
          onChange={async (e) => {
            const file = e.target.files?.[0]
            if (!file) return
            setText('')
            setError('')
            if (file.size > 128 * 1024) {
              setError('表格大小不能超过 128 KiB')
              return
            }
            try {
              setText(await file.text())
            } catch {
              setError('无法读取文件')
            }
          }}
        />
      </label>
      <textarea
        placeholder="账号,昵称"
        aria-label="账号和昵称"
        value={text}
        onChange={(e) => {
          setText(e.target.value)
          setError('')
        }}
      />
      <small>支持 UTF-8 CSV 或从电子表格复制两列，最多 100 行。无需填写密码。</small>
      {(problem || error) && <Notice tone="danger">{problem || error}</Notice>}
      {!!records.length && <Table head={['账号', '昵称']} rows={records.map((v) => [v.account, v.name])} />}
      <footer>
        <button className="primary" disabled={!canWrite || !records.length} onClick={create}>
          <UserPlus />
          创建 {records.length} 个账号
        </button>
      </footer>
    </>
  )
}

export function Accounts() {
  const { canWrite, overlay, output, hint } = useApi()
  const [input, setInput] = useState('')
  const [query, setQuery] = useState('')
  const [offset, page] = useState(0)
  const [selected, select] = useState<number[]>([])
  const list = useList('accounts', { query, offset, limit: 25 })
  const total = list.result.total || 0
  const paginate = (next: number) => {
    select([])
    page(next)
  }
  const save = () => {
    const rows = list.items.filter((a) => selected.includes(a.id))
    output(
      'fmm-accounts.csv',
      csv([
        ['编号', '账号', '昵称', '状态', '权益'],
        ...rows.map((p) => [p.id, p.account, p.name, p.enabled ? '启用' : '停用', perkNames(p.perks)]),
      ])
    ).catch((e) => hint(String(e), true))
  }
  return (
    <Require op="accounts">
      <form
        className="row"
        onSubmit={(e) => {
          e.preventDefault()
          setQuery(input.trim())
          paginate(0)
        }}
      >
        <label className="field">
          <Search />
          <input
            type="search"
            maxLength={32}
            aria-label="检索账号"
            value={input}
            onChange={(e) => setInput(e.target.value)}
            placeholder="账号、昵称或编号"
          />
        </label>
        <button>搜索</button>
        <span className="spacer" />
        <button type="button" disabled={!selected.length} onClick={save}>
          <Download />
          导出所选 ({selected.length})
        </button>
        <button
          type="button"
          disabled={!canWrite}
          className="primary"
          onClick={() => overlay('开户与批量导入', <Import refresh={list.refresh} />)}
        >
          <Upload />
          新建或导入
        </button>
      </form>
      <Card title={'账号 · ' + total} right={<Refresh list={list} />}>
        <Table
          error={list.error}
          head={['选择', '编号', '账号', '昵称', '状态', '权益', '操作']}
          rows={list.items.map((p) => [
            <input
              type="checkbox"
              aria-label={'选择 ' + p.name}
              checked={selected.includes(p.id)}
              onChange={(e) =>
                select(e.target.checked ? [...selected, p.id] : selected.filter((i) => i !== p.id))
              }
            />,
            p.id,
            p.account,
            p.name,
            <Badge tone={p.enabled ? 'good' : 'warn'}>
              {p.enabled ? '启用' : p.bannedUntil ? '临时封禁' : '停用'}
            </Badge>,
            perkNames(p.perks),
            <button
              onClick={() => overlay('账号管理 · ' + p.name, <AccountEditor r={p} refresh={list.refresh} />)}
            >
              管理
            </button>,
          ])}
        />
        <footer>
          <small>每页 25 项　导出内容不含密码</small>
          <button className="right" disabled={!offset} onClick={() => paginate(offset - 25)}>
            <ChevronLeft />
          </button>
          {Math.floor(offset / 25) + 1} / {Math.max(1, Math.ceil(total / 25))}
          <button disabled={offset + 25 >= total} onClick={() => paginate(offset + 25)}>
            <ChevronRight />
          </button>
        </footer>
      </Card>
    </Require>
  )
}
