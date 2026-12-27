import { createHash } from 'node:crypto'
import { fileURLToPath } from 'node:url'
import { lstatSync, mkdirSync, mkdtempSync, readFileSync, realpathSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve } from 'node:path'
import assert from 'node:assert/strict'

// Only copy build-manifest resources, fixed service files and known license texts.
// Never traverse a checkout, a user's home directory or a local state directory.
const root = realpathSync(fileURLToPath(new URL('..', import.meta.url)))
const release = join(root, 'release')
mkdirSync(release, { recursive: true })
assert(lstatSync(release).isDirectory() && realpathSync(release) === release)
const out = mkdtempSync(join(release, 'web-'))
const sums = []
function read(name) {
  const path = resolve(root, name)
  assert(lstatSync(path).isFile() && realpathSync(path) === path, '打包需要未经重定向的普通文件')
  return readFileSync(path)
}
function put(name, value) {
  const path = join(out, name)
  assert(relative(out, path).replaceAll('\\', '/') === name && !name.startsWith('..'))
  mkdirSync(dirname(path), { recursive: true })
  writeFileSync(path, value, { flag: 'wx' })
  sums.push(createHash('sha256').update(value).digest('hex') + '  ' + name)
}

const { name, version, type, license, engines } = JSON.parse(read('package.json'))
put(
  'package.json',
  JSON.stringify(
    { name, version, type, license, private: true, engines, scripts: { start: 'node server/main.mjs' } },
    null,
    2
  ) + '\n'
)
for (const module of ['main', 'web', 'desktop', 'history', 'ssh', 'download', 'permissions']) {
  const path = 'server/' + module + '.mjs'
  put(path, read(path))
}
const manifest = JSON.parse(read('dist/.vite/manifest.json'))
assert(manifest['index.html']?.isEntry)
const assets = new Set(Object.values(manifest).flatMap((m) => [m.file, ...(m.css || [])]))
assert(assets.size > 1 && assets.size < 64)
for (const file of [...assets].sort()) {
  assert(/^assets\/[a-zA-Z0-9_-]{1,140}-[a-zA-Z0-9_-]{8,24}\.(js|css)$/.test(file), '构建资源名异常')
  put('dist/' + file, read('dist/' + file))
}
put('dist/index.html', read('dist/index.html'))
put('LICENSE', read('../../LICENSE'))

const notices = {
  echarts: ['LICENSE', 'NOTICE', 'licenses/LICENSE-d3'],
  'lucide-react': ['LICENSE'],
  react: ['LICENSE'],
  'react-dom': ['LICENSE'],
  scheduler: ['LICENSE'],
  tslib: ['LICENSE.txt', 'CopyrightNotice.txt'],
  zrender: ['LICENSE'],
}
const { packages } = JSON.parse(read('package-lock.json'))
const bundled = Object.keys(packages)
  .filter((k) => k && !packages[k].dev)
  .sort()
assert.deepEqual(
  bundled,
  Object.keys(notices)
    .map((n) => 'node_modules/' + n)
    .sort(),
  '请核对新增依赖的第三方许可'
)
const licenses = []
for (const [pkg, files] of Object.entries(notices)) {
  const dir = 'node_modules/' + pkg
  const installed = JSON.parse(read(dir + '/package.json'))
  assert(installed.name === pkg && installed.version === packages[dir].version, '请用 npm ci 还原锁定依赖')
  licenses.push(pkg + ' ' + installed.version)
  for (const file of files) licenses.push(read(dir + '/' + file).toString('utf8'))
}
put('THIRD-PARTY-NOTICES.txt', licenses.join('\n\n') + '\n')
put(
  'README.md',
  `# 芙芙的跨年夜 · 本机 Web 运维控制台

在本目录运行 npm start 或 node server/main.mjs。需要 Node.js 24.12+，无需安装项目依赖。
启动后面板会在浏览器自动打开。关闭标签页后可在启动窗口按回车重开。直接打开 http://127.0.0.1:47631/ 可查看离线演示。

管理服务器时请先配置受限 SSH 身份和远端 fmm-ops，在系统中核验主机指纹。
填写主机名或 IP、SSH 端口，选择本机密钥并点击「保存并连接」。高级设置可填写远端用户名。也可使用本机 SSH 别名。
在「下次自动连接」中选择目标，或选「手动连接」关闭。请勿分享启动链接或将端口暴露给其他设备。

关闭标签页会断开 SSH。连接初始只读，后台及重连后自动锁定。在启动窗口按 Ctrl+C 或断开 SSH 后点击「停止本机 Web 服务」退出。
本机私有目录保存连接参数、密钥路径、偏好和匿名汇总。私钥留在原位置。备份下载到同一目录的 downloads 子目录，请妥善保管。
详细操作、部署前提和回退流程见服务端源码中的 ops/README.md 及 ops/operations.md。
`
)
put('SHA256SUMS', sums.join('\n') + '\n')
console.log('已生成本机 Web 包', relative(root, out))
