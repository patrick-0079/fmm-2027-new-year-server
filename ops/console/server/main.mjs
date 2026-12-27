import { start } from './web.mjs'
import { PublicError } from './history.mjs'
import { openPanel } from './desktop.mjs'

process.umask(0o077)
try {
  const port = Number(process.env.FMM_OPS_PORT ?? 47631)
  const app = await start({ port })
  console.log('运维面板已在本机启动', app.origin)
  const open = () =>
    openPanel(app.launchUrl()).catch(() => {
      console.error('无法打开浏览器，请检查系统默认浏览器后按回车重试')
    })
  if (!process.argv.includes('--no-open')) void open()
  if (process.stdin.isTTY) {
    console.log('关闭标签页后，在此窗口按回车可重新打开面板')
    process.stdin.on('data', open)
    app.closed.then(() => {
      process.stdin.off('data', open)
      process.stdin.pause()
    })
  }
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
