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
for (const module of ['main', 'web', 'history', 'ssh', 'download', 'permissions']) {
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
打开 http://127.0.0.1:47631/ 即可使用离线演示。按 Ctrl+C 或在已授权的「连接与偏好」中断开 SSH 后停止本机服务。

管理服务器时请先单独配置受限 SSH 身份和远端 fmm-ops，并在本机 OpenSSH 配置中设置别名、核验主机指纹。
授权时请打开服务生成的 open.html，或在网页中选择该文件。
Windows 入口位于 %LOCALAPPDATA%\\fmm-ops-web\\open.html。
Linux 与 macOS 使用 $XDG_STATE_HOME/fmm-ops-web/open.html，默认 ~/.local/state/fmm-ops-web/open.html。
入口仅供本机用户使用，服务重启后会更换。请勿分享授权文件或将服务端口暴露给其他设备。

关闭标签页会断开 SSH。连接初始只读，后台及重连后自动锁定。
别名、偏好和匿名汇总在本机私有目录中。备份下载到同一目录的 downloads 子目录，请妥善保管。
详细操作、部署前提和回退流程见服务端源码中的 ops/README.md 及 ops/operations.md。
`
)
put('SHA256SUMS', sums.join('\n') + '\n')
console.log('已生成本机 Web 包', relative(root, out))
