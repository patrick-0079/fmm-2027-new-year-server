import { start } from './web.mjs'
import { PublicError } from './history.mjs'

process.umask(0o077)
try {
  const port = Number(process.env.FMM_OPS_PORT ?? 47631)
  const app = await start({ port })
  const file = app.entry.split(/[\\/]/).at(-1)
  const location =
    process.platform === 'win32'
      ? '%LOCALAPPDATA%\\fmm-ops-web\\'
      : process.env.XDG_STATE_HOME
        ? '$XDG_STATE_HOME/fmm-ops-web/'
        : '~/.local/state/fmm-ops-web/'
  console.log('运维面板已在本机启动', app.origin)
  console.log('请从本机私有目录打开授权入口', location + file)
  console.log('按 Ctrl+C 关闭服务并断开 SSH')
  let closing = false
  const stop = async () => {
    if (closing) return
    closing = true
    await app.close()
  }
  process.on('SIGINT', stop)
  process.on('SIGTERM', stop)
} catch (e) {
  console.error(
    e.code === 'EADDRINUSE'
      ? '本机端口已被使用，请核对现有服务或更改 FMM_OPS_PORT'
      : e instanceof PublicError
        ? e.message
        : '启动失败，请检查构建产物和本机私有目录权限'
  )
  process.exitCode = 1
}
