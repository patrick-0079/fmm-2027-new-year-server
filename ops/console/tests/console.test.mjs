// These checks drive our own freshly built application. No credentials, SSH process or external site.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright'
import { fixture } from './fixture.mjs'
import { readAccounts, summary, csv } from '../src/model.ts'

test('CSV roundtrip, validation, formula protection, deduplication', () => {
  assert.deepEqual(
    readAccounts(
      csv([
        ['账号', '昵称'],
        ['trial_01', '小雪'],
      ])
    ),
    [{ account: 'trial_01', name: '小雪' }]
  )
  assert.equal(readAccounts('demo_01\t松鼠\ntrial_02\t雪花').length, 2)
  for (const bad of [
    'demo_01,旅人\nDEMO_01,星光',
    'bad;value,invalid',
    't,小星',
    'example,123456',
    'example,雪,extra',
  ])
    assert.throws(() => readAccounts(bad))
  assert(!csv([['=1+1', '+4', '@a']]).includes('"=1'))
})
test('account for gaps once and skip duplicate samples', () => {
  const r = summary([
    { ts: 1e6, ms: 1000, rx: 100, tx: 50, state: 'healthy', unexpected: 1 },
    { ts: 1e6, ms: 1000, rx: 100, tx: 50 },
    { ts: 2e6, ms: 5000, rx: 200, tx: 100, state: 'healthy', unexpected: 2 },
  ])
  assert.equal(r.total, 6000)
  assert.equal(r.drops, 3)
  assert.equal(r.rx, 1100)
  const bucket = summary([
    { ts: 2e6, ms: 10000, healthyMs: 4000, networkMs: 5000, state: 'stalled', rx: 100, tx: 90 },
  ])
  assert.equal(bucket.uptime, 40)
  assert.equal(bucket.rx, 500)
})
test(
  'all Web views, real pairing and confirmed actions against a synthetic SSH transport',
  { timeout: 180000 },
  async () => {
    let keyPath = ''
    const server = await fixture('admin', async () => keyPath)
    const { origin, requests } = server
    const edge =
      process.env.FMM_TEST_BROWSER || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe'
    let browser
    try {
      browser = await chromium.launch({
        headless: true,
        executablePath: existsSync(edge) ? edge : undefined,
        args: ['--disable-background-networking'],
      })
      const page = await browser.newPage({ viewport: { width: 1380, height: 890 }, locale: 'zh-CN' })
      page.setDefaultTimeout(8500)
      const errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      await page.route('**/*', (route) =>
        route
          .request()
          .url()
          .startsWith(origin + '/')
          ? route.continue()
          : route.abort()
      )
      const button = (text) => page.getByRole('button', { name: text, exact: true }).first()
      const side = (text) => page.locator('aside').getByRole('button', { name: text, exact: true })
      const screenshot = async (label) => {
        const dir = process.env.FMM_SCREENSHOTS
        if (dir) {
          mkdirSync(dir, { recursive: true })
          await page.screenshot({ path: join(dir, label + '.png') })
        }
      }
      await page.goto(origin)
      await button('查看离线演示').waitFor()
      await screenshot('connect')
      await button('查看离线演示').click()
      await page.locator('canvas').first().waitFor()
      const views = [
        '运行总览',
        '网络质量',
        '历史报表',
        '告警与日志',
        '在线玩家',
        '游戏房间',
        '账号管理',
        '全服运营',
        '跨年值守',
        '性能保护',
        '存档与备份',
        '服务维护',
        '连接与偏好',
      ]
      for (const [index, name] of views.entries()) {
        await side(name).click()
        await page.getByRole('heading', { level: 1, name }).waitFor()
        await page.waitForTimeout(100)
        assert(!(await page.getByText('NaN', { exact: false }).count()))
        if (name === '运行总览') await screenshot('overview')
        if (name === '网络质量') await screenshot('network')
        if (name === '在线玩家' || name === '游戏房间') {
          await button('详情').click()
          await page.locator('dialog').waitFor()
          await page.keyboard.press('Escape')
        }
        if (name === '账号管理') {
          await page.getByLabel('检索账号').fill('demo_3')
          await button('搜索').click()
          assert(await button('新建或导入').isDisabled())
          await button('管理').click()
          await page.locator('dialog').waitFor()
          assert(await button('重置密码').isDisabled())
          await page.keyboard.press('Escape')
        }
        if (name === '全服运营') await screenshot('operations')
        if (name === '跨年值守') await screenshot('festival')
        if (index === 10) assert(await button('创建备份').isDisabled())
        await page.setViewportSize({ width: 1000, height: 660 })
        await page.waitForTimeout(80)
        assert(
          await page.locator('main .body').evaluate((e) => e.scrollWidth <= e.clientWidth + 2),
          name + ' overflows'
        )
        await page.setViewportSize({ width: 390, height: 844 })
        await page.waitForTimeout(120)
        assert(
          await page.locator('main .body').evaluate((e) => e.scrollWidth <= e.clientWidth + 2),
          name + ' overflows on mobile'
        )
        if (name === '运行总览') {
          await screenshot('mobile')
          await button('打开导航').click()
          await side('网络质量').waitFor()
          await page.keyboard.press('Escape')
          await side('网络质量').waitFor({ state: 'hidden' })
        }
        await page.setViewportSize({ width: 1380, height: 890 })
      }
      await button('断开').click()
      await button('查看离线演示').waitFor()
      assert.deepEqual(errors, [])
      assert.equal(server.children.length, 0)
      await page.goto('about:blank')
      await page.goto(server.launchUrl())
      await button('选择密钥').waitFor()
      assert.equal(await page.locator('input[type=file]').count(), 0)
      assert.equal(new URL(page.url()).hash, '')
      keyPath = join(server.folder, '合成 key')
      writeFileSync(keyPath, 'synthetic placeholder')
      await page.getByLabel('主机名或 IP').fill('host.invalid')
      await page.getByLabel('SSH 端口').fill('2222')
      await button('选择密钥').click()
      await page.waitForFunction(() =>
        [...document.querySelectorAll('input')].some((i) => i.value.endsWith('合成 key'))
      )
      assert(await page.getByLabel('下次打开时自动连接').isChecked())
      await screenshot('direct')
      await page.setViewportSize({ width: 390, height: 844 })
      assert(await page.locator('main .body').evaluate((e) => e.scrollWidth <= e.clientWidth + 2))
      await screenshot('direct-mobile')
      await page.setViewportSize({ width: 1380, height: 890 })
      await button('保存并连接').click()
      await button('只读模式').waitFor()
      assert.deepEqual(server.children[0].target, { host: 'host.invalid', port: 2222, keyPath, user: '' })
      await button('只读模式').click()
      await button('管理已解锁').waitFor()
      await page.reload()
      await button('只读模式').waitFor()
      assert.equal(server.children.length, 2)
      assert(server.children[0].killed)
      assert.deepEqual(server.children[1].target, server.children[0].target)
      assert(
        !(await page.evaluate(() => JSON.stringify([localStorage, sessionStorage]))).includes('合成 key')
      )
      await button('断开').click()
      await button('编辑 server-1').click()
      assert.equal(await page.getByLabel('SSH 私钥').inputValue(), '合成 key')
      await page.getByLabel('SSH 私钥').focus()
      assert.equal(await page.getByLabel('SSH 私钥').inputValue(), keyPath)
      await page.getByLabel('SSH 端口').fill('2233')
      await page.getByLabel('下次打开时自动连接').uncheck()
      await button('仅保存').click()
      await page.locator('dialog').waitFor({ state: 'hidden' })
      await page.reload()
      await button('编辑 server-1').waitFor()
      assert.equal(server.children.length, 2)
      await button('连接').click()
      await button('只读模式').waitFor()
      assert.equal(server.children.at(-1).target.port, 2233)
      await button('断开').click()
      await button('移除 server-1').click()
      await button('确认移除').click()
      await button('选择密钥').waitFor()
      assert(existsSync(keyPath))
      await page.getByText('使用已有 SSH 别名').click()
      await page.getByLabel('本地 SSH 别名').fill('demo-lab')
      await button('保存别名').click()
      await button('本机报表').click()
      await page.getByText('当前未连接，仅查询本机历史').waitFor()
      assert(await button('服务器分钟汇总').isDisabled())
      await side('连接与偏好').click()
      await button('连接').click()
      await side('在线玩家').click()
      await button('下线').waitFor()
      assert(await button('下线').isDisabled())
      await button('只读模式').click()
      await button('下线').click()
      assert(await button('确认执行').isDisabled())
      await button('取消').click()
      assert.equal(requests.filter((r) => r.op === 'kick').length, 0)
      await button('下线').click()
      await page.locator('dialog input').fill('确认')
      await button('确认执行').click()
      await page.locator('dialog').waitFor({ state: 'hidden' })
      assert.deepEqual(
        requests.filter((r) => r.op === 'kick'),
        [{ op: 'kick', args: { id: 17, generation: 88, confirm: true }, alias: 'demo-lab' }]
      )
      await side('账号管理').click()
      await button('管理').click()
      await button('临时封禁').click()
      await page.locator('dialog').last().locator('input').fill('确认')
      await button('确认执行').click()
      await button('解除临时封禁').click()
      await page.locator('dialog').last().locator('input').fill('确认')
      await button('确认执行').click()
      await button('临时封禁').waitFor()
      assert.equal(requests.find((r) => r.op === 'unban')?.args.job, '0123456789abcdef')
      await page.keyboard.press('Escape')
      await side('在线玩家').click()
      await button('下线').waitFor()
      await button('管理已解锁').click()
      await button('只读模式').waitFor()
      assert(await button('下线').isDisabled())
      await button('断开').click()
      await button('连接').waitFor()
      assert.equal(server.children.length, 4)
      assert(server.children.every((child) => child.killed))
      await page.getByLabel('下次自动连接').selectOption('demo-lab')
      await page.getByText('SSH 别名 · 自动连接', { exact: true }).waitFor()
      await page.reload()
      await button('只读模式').waitFor()
      assert.equal(server.children.length, 5)
      assert.equal(server.children.at(-1).target, undefined)
      await button('断开').click()
      await page.getByLabel('下次自动连接').selectOption('')
      await page.getByText('SSH 别名', { exact: true }).waitFor()
      await page.reload()
      await button('连接').waitFor()
      assert.equal(server.children.length, 5)
      await button('停止本机 Web 服务').click()
      await button('确认停止本机服务').click()
      await page.getByText('本机 Web 服务已停止').waitFor()
      assert.equal(await page.evaluate(() => sessionStorage.length), 0)
      assert.deepEqual(errors, [])
    } finally {
      await browser?.close()
      await server.close()
    }
  }
)
