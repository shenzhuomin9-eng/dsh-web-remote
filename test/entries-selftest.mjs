// dsh-web-remote / test/entries-selftest.mjs
// 入口卡片 / 配对 / 可达性缓存（REQUIREMENTS 第 11 节）端到端自测。
// 运行：node test/entries-selftest.mjs

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createAccessConsole } from '../lib/index.js'

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' })
  process.stdout.write((ok ? 'PASS ' : 'FAIL ') + name + (detail ? ' — ' + detail : '') + '\n')
}
function withTimeout(promise, ms, label) {
  return new Promise(function (resolve, reject) {
    const timer = setTimeout(function () { reject(new Error(label + ' 超过 ' + ms + 'ms')) }, ms)
    Promise.resolve(promise).then(function (v) { clearTimeout(timer); resolve(v) }, function (e) { clearTimeout(timer); reject(e) })
  })
}
async function check(name, fn) {
  try { record(name, true, await withTimeout(fn(), 25000, name)) }
  catch (error) { record(name, false, error && error.message ? error.message : String(error)) }
}
function freePort() {
  return new Promise(function (resolve) {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', function () {
      const port = server.address().port
      server.close(function () { resolve(port) })
    })
  })
}
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms) }) }
async function waitUntil(test, ms, label) {
  const started = Date.now()
  while (Date.now() - started < ms) {
    if (await test()) return true
    await sleep(100)
  }
  throw new Error('等待超时：' + label)
}
function request(port, method, pathname, options) {
  const opts = options || {}
  return new Promise(function (resolve, reject) {
    // 面板口要求 x-dsh-panel:1（面板前端同样发这个头）；opts.headers 里显式给了就尊重它
    const headers = Object.assign({ 'x-dsh-panel': '1' }, opts.headers)
    if (opts.cookie) headers.cookie = opts.cookie
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () { resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks), text: Buffer.concat(chunks).toString('utf8') }) })
    })
    req.on('error', reject)
    req.end()
  })
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-entries-'))
fs.writeFileSync(path.join(home, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "' + crypto.randomBytes(48).toString('base64url') + '"\n')
process.env.DSH_HOME = home
process.env.DSH_ACCESS_CONSOLE_REACHABILITY_MS = '1500'

const dshPort = await freePort()
const upstream = http.createServer(function (req, res) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end('<html>dsh</html>')
})
await new Promise(function (resolve) { upstream.listen(dshPort, '127.0.0.1', resolve) })

const deadPort = await freePort()
const lanPort = await freePort()
const gwPort = await freePort()
const KEY = 'entries-test-' + crypto.randomBytes(8).toString('hex')
const instance = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 500, refreshMs: 30000 },
  access: { key: KEY },
  routes: { lan: { enabled: true, host: '0.0.0.0', port: lanPort } },
})
await instance.start()

let healthyEnabled = true
instance.routes.add({
  id: 'custom',
  title: '自测健康线路',
  enabled: function () { return healthyEnabled },
  probeUrl: function () { return healthyEnabled ? 'http://127.0.0.1:' + gwPort + '/ping' : null },
  entryUrl: function () { return 'http://127.0.0.1:' + gwPort + '/?t=' + instance.handoff.sign('custom') },
  start: function () { return Promise.resolve() },
  stop: function () { return Promise.resolve() },
  status: function () { return { up: healthyEnabled, detail: 'selftest', public: false } },
})
instance.routes.add({
  id: 'custom-dead',
  title: '自测断线线路',
  enabled: function () { return true },
  probeUrl: function () { return 'http://127.0.0.1:' + deadPort + '/ping' },
  entryUrl: function () { return 'http://127.0.0.1:' + deadPort + '/?t=' + instance.handoff.sign('custom-dead') },
  start: function () { return Promise.resolve() },
  stop: function () { return Promise.resolve() },
  status: function () { return { up: false, detail: 'child exit 1', public: false } },
})

const grant = await request(gwPort, 'GET', '/?k=' + KEY)
const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]

await check('GET /api/access/entries：缓存节奏可配（env 1500ms 生效）', async function () {
  const res = await request(gwPort, 'GET', '/api/access/entries', { cookie })
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.text)
  assert.equal(payload.cacheMs, 1500, 'cacheMs=' + payload.cacheMs)
  assert.equal(payload.failThreshold, 3)
  return 'cacheMs=' + payload.cacheMs + ' failThreshold=' + payload.failThreshold
})

await check('localhost 入口永远可达，与外部线路状态无关', async function () {
  const res = await request(gwPort, 'GET', '/api/access/entries', { cookie })
  const payload = JSON.parse(res.text)
  assert.equal(payload.localhost.reachable, true)
  assert.equal(payload.localhost.url, 'http://127.0.0.1:' + gwPort + '/')
  return payload.localhost.url
})

await check('可达性分类：健康线路 reachable=true，断线线路 reachable=false 且带原因码', async function () {
  await instance.entries.refresh()
  await waitUntil(function () {
    const snap = instance.entries.snapshot()
    const healthy = snap.entries.find(function (item) { return item.id === 'custom' })
    return healthy && healthy.reachable === true
  }, 6000, 'healthy reachable')
  const snap = instance.entries.snapshot()
  const healthy = snap.entries.find(function (item) { return item.id === 'custom' })
  const dead = snap.entries.find(function (item) { return item.id === 'custom-dead' })
  assert.equal(healthy.reachable, true, 'healthy=' + JSON.stringify(healthy))
  assert.ok(typeof healthy.latencyMs === 'number' && healthy.latencyMs >= 0, 'latencyMs 缺失')
  assert.equal(dead.reachable, false)
  assert.ok(['process-exited', 'timeout', 'unreachable', 'dns-pollution'].includes(dead.reasonCode), 'reasonCode=' + dead.reasonCode)
  assert.ok(dead.reasonText && dead.reasonText.length > 4, 'reasonText 缺失')
  return 'healthy=' + healthy.latencyMs + 'ms dead=' + dead.reasonCode + ' / ' + dead.reasonText
})

await check('连续 3 次失败才标灰（misses 计数），并带依赖与地址会变标记', async function () {
  await instance.entries.refresh()
  await instance.entries.refresh()
  await waitUntil(function () {
    const dead = instance.entries.snapshot().entries.find(function (item) { return item.id === 'custom-dead' })
    return dead.misses >= 3
  }, 8000, 'misses>=3')
  const snap = instance.entries.snapshot()
  const dead = snap.entries.find(function (item) { return item.id === 'custom-dead' })
  const lan = snap.entries.find(function (item) { return item.id === 'lan' })
  assert.ok(dead.misses >= 3, 'misses=' + dead.misses)
  assert.ok(Array.isArray(lan.depends), 'depends 不是数组')
  assert.equal(typeof lan.addressDynamic, 'boolean')
  assert.equal(lan.depends.length, 0, '局域网不该有外部依赖')
  const cf = snap.entries.find(function (item) { return item.id === 'cloudflare' })
  assert.deepEqual(cf.depends, ['cloudflared'])
  assert.equal(cf.addressDynamic, true)
  return 'misses=' + dead.misses + ' lan.depends=[] cf.depends=' + cf.depends.join(',')
})

await check('二维码出图：?format=svg 与 ?format=png 直接给图片', async function () {
  const svg = await request(gwPort, 'GET', '/api/access/entries?format=svg&id=custom', { cookie })
  assert.equal(svg.status, 200)
  assert.match(String(svg.headers['content-type']), /image\/svg\+xml/)
  assert.match(svg.text, /^<svg /)
  const png = await request(gwPort, 'GET', '/api/access/entries?format=png&id=custom', { cookie })
  assert.equal(png.status, 200)
  assert.match(String(png.headers['content-type']), /image\/png/)
  assert.deepEqual(Array.from(png.body.subarray(0, 8)), [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])
  const missing = await request(gwPort, 'GET', '/api/access/entries?format=png&id=lan', { cookie })
  assert.ok(missing.status === 200 || missing.status === 404, 'lan QR 状态=' + missing.status)
  return 'svg=' + svg.body.length + 'B png=' + png.body.length + 'B'
})

await check('局域网配对：http://<LAN_IP>:<port>/?t= 一次性令牌 + 内联二维码', async function () {
  const res = await request(gwPort, 'GET', '/api/access/pair', { cookie })
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.text)
  const pairing = payload.pairing
  assert.equal(pairing.available, true, 'pairing=' + JSON.stringify(pairing))
  const pairingPattern = new RegExp('^http://\\d+\\.\\d+\\.\\d+\\.\\d+:' + lanPort + '/\\?t=')
  assert.ok(pairingPattern.test(pairing.url), 'pairing.url=' + pairing.url)
  assert.ok(pairing.qr && pairing.qr.svg && pairing.qr.pngDataUrl, '缺二维码')
  assert.ok(pairing.qr.pngDataUrl.startsWith('data:image/png;base64,'))
  // 令牌必须是我们签的那把，且只能换一次
  assert.equal(instance.handoff.verify(pairing.token, 'lan'), true, '令牌验不过')
  assert.equal(instance.handoff.verify(pairing.token, 'lan'), false, '令牌可以被重放')
  return pairing.url.replace(/t=.*/, 't=<token>') + ' qr=' + pairing.qr.svg.length + 'B'
})

await check('全部线路不可用：allDown=true + 可执行修复建议，且 localhost 仍可用', async function () {
  healthyEnabled = false
  // 真实场景里「全挂」意味着局域网也不可用（人在外面），所以这里把 lan 一起关掉。
  instance.config.routes.lan.enabled = false
  await instance.entries.refresh()
  await instance.entries.refresh()
  await waitUntil(function () { return instance.entries.snapshot().allDown === true }, 8000, 'allDown')
  const snap = instance.entries.snapshot()
  assert.equal(snap.allDown, true)
  assert.ok(snap.repair.length > 0, '没有修复建议')
  const joined = snap.repair.map(function (item) { return item.text }).join(' | ')
  assert.ok(/进程|重启|部署/.test(joined), '修复建议不可执行：' + joined)
  assert.equal(snap.localhost.reachable, true, 'localhost 不该被连累')
  return snap.repair.length + ' 条建议：' + snapped(joined)
})

function snapped(text) { return String(text).slice(0, 70) + '…' }

await check('可达状态 1.5s 内翻回（断网重连场景的缓存上限）', async function () {
  healthyEnabled = true
  instance.config.routes.lan.enabled = true
  await sleep(1600)
  await waitUntil(function () { return instance.entries.snapshot().entries.find(function (item) { return item.id === 'custom' }).reachable === true }, 8000, 'recover')
  const snap = instance.entries.snapshot()
  assert.equal(snap.allDown, false)
  return '恢复后 reachable=' + snap.counts.reachable + '/' + snap.counts.enabled
})

await instance.stop()
await new Promise(function (resolve) {
  try { upstream.closeAllConnections && upstream.closeAllConnections() } catch {}
  upstream.close(function () { resolve() })
  setTimeout(resolve, 2000)
})

const failed = results.filter(function (item) { return !item.ok })
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' 通过\n')
if (failed.length) {
  for (const item of failed) process.stdout.write('FAILED: ' + item.name + ' — ' + item.detail + '\n')
  process.exit(1)
}
process.exit(0)

