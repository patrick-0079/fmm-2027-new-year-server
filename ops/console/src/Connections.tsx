import { useState } from 'react'
import { FolderOpen, Pencil, Plus, Server, Terminal, Trash2 } from 'lucide-react'
import { invoke, useApi } from './api'
import type { SshTarget } from './model'
import { Modal, Notice } from './ui'

function nextName(names: string[]) {
  let number = 1
  while (names.includes('server-' + number)) number++
  return 'server-' + number
}

type Editor = { name: string; target?: SshTarget }

function ConnectionEditor({ name, target, close }: Editor & { close?: () => void }) {
  const { settings, saveConnection, connect, hint } = useApi()
  const [alias, setAlias] = useState(name)
  const [host, setHost] = useState(target?.host ?? '')
  const [port, setPort] = useState(String(target?.port ?? 22))
  const [user, setUser] = useState(target?.user ?? '')
  const [keyPath, setKeyPath] = useState(target?.keyPath ?? '')
  const [showPath, setShowPath] = useState(false)
  const [automatic, setAutomatic] = useState(target ? settings.autoConnect === name : !settings.autoConnect)
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')

  async function chooseKey() {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const path = await invoke<string>('pick_key')
      if (path) setKeyPath(path)
    } catch (e) {
      setError(e instanceof Error ? e.message : '请选择本机密钥文件')
    } finally {
      setBusy(false)
    }
  }

  async function submit(open: boolean) {
    if (busy) return
    setBusy(true)
    setError('')
    try {
      const id = alias.trim() || nextName(settings.profiles)
      const path = keyPath.trim().replace(/^"(.+)"$/, '$1')
      await saveConnection(
        id,
        { host: host.trim(), port: Number(port), user: user.trim(), keyPath: path },
        !!target,
        automatic
      )
      close?.()
      if (open) connect(id)
      else hint(automatic ? '已保存，下次打开面板将自动连接 ' + id : '已保存连接 ' + id)
    } catch (e) {
      setError(e instanceof Error ? e.message : '保存失败，请检查连接信息')
      setBusy(false)
    }
  }

  const form = (
    <form
      className="connectionForm"
      autoComplete="off"
      onSubmit={(e) => {
        e.preventDefault()
        void submit((e.nativeEvent as SubmitEvent).submitter?.getAttribute('value') === 'connect')
      }}
    >
      <div className="connectionHost">
        <label>
          主机名或 IP
          <input
            required
            maxLength={253}
            spellCheck={false}
            autoCapitalize="none"
            placeholder="域名、IPv4 或 IPv6"
            value={host}
            onChange={(e) => setHost(e.target.value)}
          />
        </label>
        <label>
          SSH 端口
          <input
            required
            type="number"
            min="1"
            max="65535"
            value={port}
            onChange={(e) => setPort(e.target.value)}
          />
        </label>
      </div>
      <div className="connectionKey">
        <label>
          SSH 私钥
          <input
            required
            spellCheck={false}
            maxLength={2048}
            placeholder="选择文件或粘贴绝对路径"
            value={showPath ? keyPath : keyPath.split(/[\\/]/).at(-1)}
            onFocus={() => setShowPath(true)}
            onBlur={() => setShowPath(false)}
            onChange={(e) => setKeyPath(e.target.value)}
          />
        </label>
        <button type="button" disabled={busy} onClick={chooseKey}>
          <FolderOpen /> 选择密钥
        </button>
      </div>
      <details open={!!target?.user}>
        <summary>高级设置 · SSH 用户名与连接名称</summary>
        <div className="connectionNames">
          <label>
            SSH 用户名
            <input
              maxLength={64}
              spellCheck={false}
              autoCapitalize="none"
              placeholder="留空自动匹配"
              value={user}
              onChange={(e) => setUser(e.target.value)}
            />
          </label>
          <label>
            连接名称
            <input
              readOnly={!!target}
              maxLength={63}
              spellCheck={false}
              placeholder={nextName(settings.profiles)}
              value={alias}
              onChange={(e) => setAlias(e.target.value)}
            />
          </label>
        </div>
        <p>留空时优先匹配本机专用配置，否则使用本机用户名。连接名称用于区分本机报表。</p>
      </details>
      <label className="autoConnect">
        <input type="checkbox" checked={automatic} onChange={(e) => setAutomatic(e.target.checked)} />
        下次打开时自动连接
      </label>
      {automatic && settings.autoConnect && settings.autoConnect !== name && (
        <p>将替换当前自动连接目标 {settings.autoConnect}。</p>
      )}
      {error && <Notice tone="danger">{error}</Notice>}
      <footer>
        <button type="submit" disabled={busy}>
          仅保存
        </button>
        <button type="submit" className="primary" value="connect" disabled={busy}>
          保存并连接
        </button>
      </footer>
    </form>
  )
  return close ? (
    <Modal title={target ? '编辑服务器' : '添加服务器'} close={close} busy={busy}>
      {form}
    </Modal>
  ) : (
    form
  )
}

export function Connections() {
  const { settings, save, connect, openReport, link, hint } = useApi()
  const [name, setName] = useState('')
  const [editing, setEditing] = useState<Editor | null>(null)
  const [removing, setRemoving] = useState('')
  const valid = /^[A-Za-z0-9][A-Za-z0-9._-]{0,62}$/.test(name) && !settings.profiles.includes(name)
  const idle = link.state === 'disconnected'

  async function edit(name: string) {
    try {
      const target = await invoke<SshTarget>('connection', { alias: name })
      setEditing({ name, target })
    } catch (e) {
      hint(String(e), true)
    }
  }

  return (
    <>
      {settings.profiles.map((alias) => {
        const direct = settings.direct.includes(alias)
        return (
          <div className="profile" key={alias}>
            {direct ? <Server /> : <Terminal />}
            <div className="profileName">
              <strong>{alias}</strong>
              <small>
                {direct ? '直连' : 'SSH 别名'}
                {settings.autoConnect === alias && ' · 自动连接'}
              </small>
            </div>
            <div className="profileActions">
              <button disabled={!idle} onClick={() => openReport(alias)}>
                本机报表
              </button>
              {direct && (
                <button
                  aria-label={'编辑 ' + alias}
                  title="编辑连接"
                  disabled={!idle}
                  onClick={() => edit(alias)}
                >
                  <Pencil />
                </button>
              )}
              <button
                aria-label={'移除 ' + alias}
                title="移除连接"
                disabled={!idle}
                onClick={() => setRemoving(alias)}
              >
                <Trash2 />
              </button>
              <button className="primary" disabled={!idle} onClick={() => connect(alias)}>
                连接
              </button>
            </div>
          </div>
        )
      })}
      {settings.profiles.length > 0 && (
        <label className="autoTarget">
          下次自动连接
          <select
            value={settings.autoConnect}
            onChange={(e) => save({ ...settings, autoConnect: e.target.value })}
          >
            <option value="">手动连接</option>
            {settings.profiles.map((name) => (
              <option key={name}>{name}</option>
            ))}
          </select>
        </label>
      )}
      {settings.direct.length === 0 && idle ? (
        <ConnectionEditor name={nextName(settings.profiles)} />
      ) : (
        <button disabled={!idle} onClick={() => setEditing({ name: nextName(settings.profiles) })}>
          <Plus /> 添加服务器
        </button>
      )}
      <details>
        <summary>使用已有 SSH 别名</summary>
        <form
          className="row"
          autoComplete="off"
          onSubmit={async (e) => {
            e.preventDefault()
            if (valid && (await save({ ...settings, profiles: [...settings.profiles, name] }))) setName('')
          }}
        >
          <input
            className="grow"
            disabled={!idle}
            value={name}
            placeholder="本地 SSH 别名"
            aria-label="本地 SSH 别名"
            maxLength={63}
            onChange={(e) => setName(e.target.value.trim())}
          />
          <button disabled={!idle || !valid}>保存别名</button>
        </form>
      </details>
      {idle && editing && <ConnectionEditor {...editing} close={() => setEditing(null)} />}
      {idle && removing && (
        <Modal title="移除本机连接" close={() => setRemoving('')}>
          <p>移除 {removing} 的连接配置及自动连接设置？密钥文件、系统 SSH 配置和历史报表会保留。</p>
          <footer>
            <button onClick={() => setRemoving('')}>取消</button>
            <button
              className="destructive"
              onClick={async () => {
                const saved = await save({
                  ...settings,
                  profiles: settings.profiles.filter((v) => v !== removing),
                  autoConnect: settings.autoConnect === removing ? '' : settings.autoConnect,
                })
                if (saved) setRemoving('')
              }}
            >
              确认移除
            </button>
          </footer>
        </Modal>
      )}
    </>
  )
}
