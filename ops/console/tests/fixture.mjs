import { EventEmitter } from 'node:events'
import { PassThrough } from 'node:stream'
import { createInterface } from 'node:readline'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { start } from '../server/web.mjs'

process.umask(0o077)

export function fakeSsh(role = 'admin') {
  const requests = [],
    children = []
  const launch = (alias, target) => {
    const child = Object.assign(new EventEmitter(), {
      target,
      stdin: new PassThrough(),
      stdout: new PassThrough(),
      killed: false,
      kill() {
        if (this.killed) return
        this.killed = true
        this.stdout.end()
        this.emit('close', 0)
      },
      send(obj) {
        this.stdout.write(JSON.stringify(obj) + '\n')
      },
      event(event, data) {
        this.send({ event, data })
      },
      hold: '',
    })
    children.push(child)
    const sample = { ts: Date.now(), ms: 1000, state: 'healthy', online: 1, rx: 412, tx: 620 }
    createInterface({ input: child.stdin }).on('line', (line) => {
      const { id, op, args } = JSON.parse(line)
      requests.push({ op, args, alias })
      if (op === child.hold) return
      let result = { message: '已确认', items: [] }
      if (op === 'overview') result = { role, sample, controls: { login: true } }
      if (op === 'players') result = { items: [{ id: 17, name: '演示角色', generation: 88 }] }
      if (op === 'accounts')
        result = {
          total: 1,
          items: [{ id: 17, account: 'demo_lab', name: '演示角色', enabled: true, perks: [] }],
        }
      if (op === 'ban')
        result = { message: '已临时停用', job: '0123456789abcdef', until: Date.now() + 1800000 }
      if (op === 'subscribe') result = { interval: args.interval }
      child.send({ id, ok: true, result })
      if (op === 'subscribe' && !child.subscribed) {
        child.subscribed = true
        child.event('sample', sample)
      }
    })
    return child
  }
  return { launch, requests, children }
}

export async function fixture(role, pickKey) {
  const folder = mkdtempSync(join(tmpdir(), 'fmm-web-test-'))
  const ssh = fakeSsh(role)
  const app = await start({ port: 0, folder, launch: ssh.launch, pickKey })
  return {
    ...app,
    ...ssh,
    folder,
    async close() {
      await app.close()
      rmSync(folder, { force: true, recursive: true })
    },
  }
}
