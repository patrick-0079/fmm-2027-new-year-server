import { createContext, useContext, useEffect, useState } from 'react'
import type { Settings, Link, Row, Sample, SshTarget } from './model'

export { invoke, listen, stream } from './transport'
export const pages = {
  home: '运行总览',
  network: '网络质量',
  history: '历史报表',
  players: '在线玩家',
  rooms: '游戏房间',
  accounts: '账号管理',
  events: '告警与日志',
  protect: '性能保护',
  backups: '存档与备份',
  ops: '全服运营',
  festival: '跨年值守',
  service: '服务维护',
  settings: '连接与偏好',
}
export type Page = keyof typeof pages
export type Action = (
  title: string,
  risk: string,
  op: string,
  args?: Row,
  danger?: boolean
) => Promise<Row | null>
type Api = {
  page: Page
  go: (page: Page) => void
  s: Sample
  o: Row
  samples: Sample[]
  link: Link
  demo: boolean
  ready: boolean
  can: (op: string) => boolean
  canWrite: boolean
  unlock: (v: boolean) => void
  connect: (alias: string, demo?: boolean) => void
  disconnect: () => void
  openReport: (alias: string) => void
  idle: boolean
  paired: boolean
  settings: Settings
  save: (next: Settings) => Promise<boolean>
  saveConnection: (alias: string, target: SshTarget, edit: boolean, automatic: boolean) => Promise<void>
  refresh: () => void
  alerts: Row[]
  traffic: Row
  progress: Row
  rpc: (op: string, args?: Row) => Promise<Row>
  act: Action
  hint: (message: string, bad?: boolean) => void
  overlay: (title: string, content: React.ReactNode) => void
  history: (minutes: number) => Promise<Sample[]>
  output: (name: string, text: string) => Promise<void>
}
export const Context = createContext<Api | null>(null)
export const useApi = () => useContext(Context)!

export { allow } from '../server/permissions.mjs'

export function useList(op: string, args: Row = {}, poll = 0) {
  const api = useApi()
  const [result, setResult] = useState<Row>({})
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [tick, setTick] = useState(0)
  const key = JSON.stringify(args)
  const valid = api.ready && api.can(op)
  const paused =
    api.idle ||
    api.s.state !== 'healthy' ||
    api.s.critical ||
    [api.s.level, api.s.admission, api.s.disk].some((value) => value >= 3) ||
    api.o.pressure?.network >= 65
  useEffect(() => {
    setResult({})
    setError('')
  }, [op, key, api.link.alias])
  useEffect(() => {
    if (!valid) return
    let cancelled = false
    async function run() {
      if (cancelled) return
      if (document.hidden) {
        setBusy(false)
        return
      }
      setBusy(true)
      try {
        const data = await api.rpc(op, JSON.parse(key))
        if (cancelled) return
        setResult(data)
        setError('')
      } catch (e) {
        if (!cancelled) {
          setError(String(e))
          setResult({})
        }
      } finally {
        if (!cancelled) setBusy(false)
      }
    }
    void run()
    return () => {
      cancelled = true
    }
  }, [op, key, tick, valid, api.link.alias])
  useEffect(() => {
    if (!poll || !valid || paused || busy) return
    const timer = window.setInterval(
      () => {
        if (!document.hidden) setTick((n) => n + 1)
      },
      Math.max(poll, api.settings.interval) * 1000
    )
    return () => clearInterval(timer)
  }, [valid, poll, api.settings.interval, paused, busy])
  const items: Row[] = valid ? result.items || [] : []
  return { result, items, busy, error, paused, refresh: () => setTick((n) => n + 1) }
}
