import { useEffect, useRef, type ReactNode } from 'react'
import { ChevronRight, Database, RefreshCw, X, LockKeyhole } from 'lucide-react'
import { useApi } from './api'
import { read, time, type Row } from './model'

export function Badge({ tone = '', children }: { tone?: string; children: ReactNode }) {
  return (
    <span className={'badge ' + tone}>
      <i />
      {children}
    </span>
  )
}
export function Card({
  title,
  right,
  children,
  wide,
  className = '',
}: {
  title?: ReactNode
  children: ReactNode
  right?: ReactNode
  wide?: boolean
  className?: string
}) {
  return (
    <section className={'card ' + className + (wide ? ' wide' : '')}>
      {title && (
        <header>
          <h3>{title}</h3>
          {right}
        </header>
      )}
      {children}
    </section>
  )
}
export function Metric({
  caption,
  value,
  note,
  icon,
  tone = '',
}: {
  caption: ReactNode
  value: ReactNode
  note?: ReactNode
  icon?: ReactNode
  tone?: string
}) {
  return (
    <div className={'metric ' + tone}>
      <span>
        {caption}
        {icon}
      </span>
      <strong>{value}</strong>
      {note && <small>{note}</small>}
    </div>
  )
}
export function KV({ data }: { data: Row }) {
  return (
    <dl>
      {Object.entries(data).map(([k, v]) => (
        <div key={k}>
          <dt>{k}</dt>
          <dd>{v == null ? '—' : typeof v === 'boolean' ? read(v) : v}</dd>
        </div>
      ))}
    </dl>
  )
}
export function More({ onClick, children }: { onClick: () => void; children: ReactNode }) {
  return (
    <button className="ghost" onClick={onClick}>
      {children}
      <ChevronRight size={14} />
    </button>
  )
}
export function Refresh({ list }: { list: { busy: boolean; refresh: () => void } }) {
  return (
    <button disabled={list.busy} onClick={list.refresh}>
      <RefreshCw className={list.busy ? 'spin' : ''} />
      刷新
    </button>
  )
}
export function Notice({ children, tone = '' }: { children: ReactNode; tone?: string }) {
  return <div className={'notice ' + tone}>{children}</div>
}
export function Table({
  head,
  rows,
  empty = '暂无记录',
  error,
}: {
  head: ReactNode[]
  rows: ReactNode[][]
  empty?: string
  error?: string
}) {
  return (
    <div className="scroll">
      <table>
        <thead>
          <tr>
            {head.map((h, i) => (
              <th key={i}>{h}</th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i}>
              {r.map((cell, j) => (
                <td key={j}>{cell ?? '—'}</td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
      {(!rows.length || error) && (
        <div className="empty">
          <Database />
          {error || empty}
        </div>
      )}
    </div>
  )
}
export function Logs({ rows, error }: { rows: Row[]; error?: string }) {
  return (
    <Table
      error={error}
      head={['北京时间', '级别', '事件', '摘要']}
      rows={rows.map((row) => [
        time(row.ts, true),
        <Badge tone={/error|critical/i.test(row.level) ? 'danger' : /warn/i.test(row.level) ? 'warn' : ''}>
          {row.level}
        </Badge>,
        row.event,
        <span className="wrap">{row.message || '—'}</span>,
      ])}
    />
  )
}
export function Require({ op, children }: { op: string; children: ReactNode }) {
  const api = useApi()
  return api.can(op) ? (
    <>{children}</>
  ) : (
    <Notice tone="warn">
      <LockKeyhole />
      当前服务器角色无此权限。
    </Notice>
  )
}
export function Modal({
  title,
  close,
  children,
  busy,
}: {
  title: string
  close: () => void
  children: ReactNode
  busy?: boolean
}) {
  const ref = useRef<HTMLDialogElement>(null)
  useEffect(() => {
    const node = ref.current!
    node.showModal()
    return () => node.close()
  }, [])
  return (
    <dialog
      ref={ref}
      onCancel={(e) => {
        e.preventDefault()
        if (!busy) close()
      }}
    >
      <header>
        <h3>{title}</h3>
        <button disabled={busy} aria-label="关闭" onClick={close}>
          <X />
        </button>
      </header>
      {children}
    </dialog>
  )
}
export function Switch({
  value,
  onChange,
  disabled,
  name,
}: {
  value: boolean
  onChange: (v: boolean) => void
  disabled?: boolean
  name: string
}) {
  return (
    <button
      role="switch"
      aria-label={name}
      aria-checked={!!value}
      className="switch"
      disabled={disabled}
      onClick={() => onChange(!value)}
    >
      <span />
    </button>
  )
}
