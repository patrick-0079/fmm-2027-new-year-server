// The secret is generated anew by the local service and never sent to a remote host.
const tab = crypto.randomUUID()
const tokenKey = 'ops.local.session'
const fragment = location.hash.match(/^#access=([A-Za-z0-9_-]{43})$/)
if (location.hash) history.replaceState(null, '', location.pathname)
let token = fragment?.[1] || sessionStorage.getItem(tokenKey) || ''
const bus = new EventTarget()

export async function listen<T>(event: string, fn: (msg: { payload: T }) => void) {
  const handler = (e: Event) => fn({ payload: (e as CustomEvent).detail })
  bus.addEventListener(event, handler)
  return () => bus.removeEventListener(event, handler)
}

function emit(event: string, data: unknown) {
  bus.dispatchEvent(new CustomEvent(event, { detail: data }))
}

async function call(name: string, args: unknown, signal?: AbortSignal) {
  if (!token) throw Error('请先使用本机授权入口')
  return fetch('/api/' + name, {
    method: 'POST',
    mode: 'same-origin',
    credentials: 'omit',
    cache: 'no-store',
    redirect: 'error',
    signal,
    headers: { 'Content-Type': 'application/json', 'X-FMM-Session': token, 'X-FMM-Panel': tab },
    body: JSON.stringify(args),
  })
}

export async function invoke<T = unknown>(name: string, args: unknown = {}): Promise<T> {
  let reply
  try {
    reply = await (await call(name, args)).json()
  } catch {
    throw Error('本机服务连接中断，操作结果未知，请核对审计记录')
  }
  if (reply.error) throw Error(reply.error)
  return reply.result
}

export async function pair(file: File) {
  if (file.size > 2048) throw Error('请选择本机服务生成的 open.html 授权文件')
  const text = await file.text()
  const match = text.match(/url=(http:\/\/127\.0\.0\.1:\d+)\/#access=([A-Za-z0-9_-]{43})"/)
  if (!match || match[1] !== location.origin) throw Error('该文件不属于当前本机服务，请核对端口')
  sessionStorage.setItem(tokenKey, match[2])
  location.reload()
}

export function stream() {
  const controller = new AbortController()
  const { signal } = controller
  async function run() {
    if (!token) return
    let retries = 0
    while (!signal.aborted) {
      try {
        const r = await call('events', {}, signal)
        if (!r.ok || !r.body) {
          if (r.status === 409 && retries++ < 2) {
            await new Promise((resolve) => setTimeout(resolve, 600))
            continue
          }
          if (r.status === 403) {
            token = ''
            sessionStorage.removeItem(tokenKey)
          }
          emit('lost', (await r.json()).error)
          return
        }
        sessionStorage.setItem(tokenKey, token)
        retries = 0
        const reader = r.body.pipeThrough(new TextDecoderStream()).getReader()
        let buffer = ''
        for (;;) {
          const { value, done } = await reader.read()
          if (done) break
          buffer += value
          const lines = buffer.split('\n')
          buffer = lines.pop()!
          for (const line of lines) {
            const { event, data } = JSON.parse(line)
            if (event === 'stopped') {
              token = ''
              sessionStorage.removeItem(tokenKey)
              emit('stopped', null)
              return
            }
            if (event !== 'heartbeat') emit(event, data)
          }
        }
      } catch {
        /* A broken local stream cancels its SSH session. */
      }
      if (signal.aborted) return
      emit('lost', '本机服务连接中断，正在重新连接')
      await new Promise((resolve) => setTimeout(resolve, Math.min(15000, 1000 * 2 ** Math.min(4, retries++))))
    }
  }
  void run()
  const close = () => controller.abort()
  const restore = (e: PageTransitionEvent) => {
    if (e.persisted) location.reload()
  }
  window.addEventListener('pagehide', close)
  window.addEventListener('pageshow', restore)
  return () => {
    window.removeEventListener('pagehide', close)
    window.removeEventListener('pageshow', restore)
    close()
  }
}
