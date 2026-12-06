#!/usr/bin/env node
// dsh-web-remote / scripts/verify-routes-toggle.mjs
// p13 自检：POST /api/access/routes（开关线路）。
// 覆盖：404/400/405 人话错误、真开关（lan 起停 + TCP 可连/连不上）、幂等、同 id 并发合并、
// 相反目标串行、依赖缺失 409、开关后探测缓存刷新。
// 运行：node scripts/verify-routes-toggle.mjs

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
async function check(name, fn) {
  try { record(name, true, await fn()) } catch (error) { record(name, false, error && error.message ? error.message : String(error)) }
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
function connectable(port, timeoutMs) {
  return new Promise(function (resolve) {
    const socket = net.connect(port, '127.0.0.1')
    const done = function (value) { socket.destroy(); resolve(value) }
    socket.setTimeout(timeoutMs || 800, function () { done(false) })
    socket.once('connect', function () { done(true) })
    socket.once('error', function () { done(false) })
  })
}
function call(port, method, pathname, options) {
  const opts = options || {}
  return new Promise(function (resolve, reject) {
    // t18：面板管理面统一要 x-dsh-panel:1（无头 401）；需要测「无头」时显式传 {'x-dsh-panel': ''} 覆盖
    const headers = Object.assign({ 'x-dsh-panel': '1' }, opts.headers)
    if (opts.cookie) headers.cookie = opts.cookie
    const payload = opts.body === undefined ? null : (typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body))
    if (payload !== null) headers['content-length'] = String(Buffer.byteLength(payload))
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, headers: res.headers, text, json })
      })
    })
    req.on('error', reject)
    if (payload !== null) req.end(payload)
    else req.end()
  })
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-toggle-'))
fs.writeFileSync(path.join(home, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "' + crypto.randomBytes(48).toString('base64url') + '"\n')
process.env.DSH_HOME = home

const dshPort = await freePort()
const upstream = http.createServer(function (req, res) { res.writeHead(200); res.end('dsh') })
await new Promise(function (resolve) { upstream.listen(dshPort, '127.0.0.1', resolve) })

const gwPort = await freePort()
const lanPort = await freePort()
const KEY = 'toggle-test-' + crypto.randomBytes(8).toString('hex')
const instance = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 500, refreshMs: 30000 },
  access: { key: KEY },
  routes: {
    lan: { enabled: false, host: '0.0.0.0', port: lanPort },
    custom: { enabled: false },
  },
})
await instance.start()

// 可计数的第三方线路：enabled() 读归一化配置，start/stop 累加计数器
const counters = { start: 0, stop: 0 }
instance.routes.add({
  id: 'custom',
  title: '可计数线路',
  enabled: function () { return instance.config.routes.custom.enabled === true },
  probeUrl: function () { return instance.config.routes.custom.enabled ? 'http://127.0.0.1:' + gwPort + '/ping' : null },
  entryUrl: function () { return instance.config.routes.custom.enabled ? 'http://127.0.0.1:' + gwPort + '/?t=' + instance.handoff.sign('custom') : null },
  start: function () { counters.start += 1; return new Promise(function (resolve) { setTimeout(resolve, 150) }) },
  stop: function () { counters.stop += 1; return new Promise(function (resolve) { setTimeout(resolve, 150) }) },
  status: function () { return { up: instance.config.routes.custom.enabled, detail: 'counter-route', public: false } },
})

const grant = await call(gwPort, 'GET', '/?k=' + KEY)
const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]
const toggle = function (body) { return call(gwPort, 'POST', '/api/access/routes', { cookie, body }) }

await check('400：缺 id —— 人话里列出可用 id', async function () {
  const res = await toggle({ enabled: true })
  if (res.status !== 400) throw new Error('status=' + res.status)
  if (!/缺少 id/.test(res.json.reason) || !/lan/.test(res.json.reason)) throw new Error('reason=' + res.json.reason)
  return res.json.reason.slice(0, 60)
})

await check('400：enabled 不是布尔 / 请求体不是 JSON', async function () {
  const badType = await toggle({ id: 'lan', enabled: 'yes' })
  if (badType.status !== 400 || !/true 或 false/.test(badType.json.reason)) throw new Error('badType=' + JSON.stringify(badType.json))
  const badJson = await toggle('{not json')
  if (badJson.status !== 400 || !/合法 JSON/.test(badJson.json.reason)) throw new Error('badJson=' + JSON.stringify(badJson.json))
  return '两个 400 都给了解释'
})

await check('404：未知 id —— reason 里带已注册列表', async function () {
  const res = await toggle({ id: 'nope', enabled: true })
  if (res.status !== 404) throw new Error('status=' + res.status)
  if (!/没有这条线路/.test(res.json.reason) || !/cloudflare/.test(res.json.reason)) throw new Error('reason=' + res.json.reason)
  return res.json.reason.slice(0, 60)
})

await check('405：PUT 被拒且带 Allow', async function () {
  const res = await call(gwPort, 'PUT', '/api/access/routes', { cookie, body: { id: 'lan', enabled: true } })
  if (res.status !== 405) throw new Error('status=' + res.status)
  if (String(res.headers.allow || '').indexOf('POST') === -1) throw new Error('allow=' + res.headers.allow)
  return 'allow=' + res.headers.allow
})

await check('开关开启：lan 真的监听，卡片带 url/status，TCP 可连', async function () {
  const res = await toggle({ id: 'lan', enabled: true })
  if (res.status !== 200 || !res.json.ok) throw new Error(JSON.stringify(res.json))
  const route = res.json.route
  if (route.id !== 'lan' || route.enabled !== true) throw new Error('route=' + JSON.stringify(route))
  const lanPattern = new RegExp('^http://\\d+\\.\\d+\\.\\d+\\.\\d+:' + lanPort + '/\\?t=')
  if (!lanPattern.test(String(route.url))) throw new Error('url=' + route.url)
  if (!(await connectable(lanPort))) throw new Error('lan 端口连不上')
  return 'url=' + String(route.url).replace(/t=.*/, 't=***') + ' reachable=' + route.reachable
})

await check('幂等：重复开启仍 200，不报错', async function () {
  const res = await toggle({ id: 'lan', enabled: true })
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text)
  return 'took=' + res.json.toggled.tookMs + 'ms'
})

await check('开关关闭：lan 停止监听，卡片 enabled=false，TCP 连不上', async function () {
  const res = await toggle({ id: 'lan', enabled: false })
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text)
  if (res.json.route.enabled !== false) throw new Error('route=' + JSON.stringify(res.json.route))
  if (await connectable(lanPort)) throw new Error('端口还开着')
  return 'closed, entries.counts=' + JSON.stringify(res.json.entries.counts)
})

await check('并发合并：同一 id 两个相同请求只 start 一次', async function () {
  counters.start = 0
  const [a, b] = await Promise.all([toggle({ id: 'custom', enabled: true }), toggle({ id: 'custom', enabled: true })])
  if (a.status !== 200 || b.status !== 200) throw new Error('status=' + a.status + '/' + b.status)
  if (counters.start !== 1) throw new Error('start 被调用 ' + counters.start + ' 次')
  return 'start=' + counters.start + '（合并成功）'
})

await check('相反目标串行：先 enable 再 disable，最终关闭且没有交叉执行', async function () {
  counters.start = 0
  counters.stop = 0
  const first = toggle({ id: 'custom', enabled: true })
  const second = toggle({ id: 'custom', enabled: false })
  const [a, b] = await Promise.all([first, second])
  if (a.status !== 200 || b.status !== 200) throw new Error('status=' + a.status + '/' + b.status + ' ' + (a.text + b.text).slice(0, 200))
  if (instance.config.routes.custom.enabled !== false) throw new Error('最终状态不是关闭')
  if (counters.start !== 1 || counters.stop !== 1) throw new Error('start=' + counters.start + ' stop=' + counters.stop)
  if (b.json.route.enabled !== false) throw new Error('最后一次响应不是关闭：' + JSON.stringify(b.json.route))
  return 'start=' + counters.start + ' stop=' + counters.stop + ' 最终=关闭'
})

await check('依赖缺失：开启 cloudflare 回 409 + 可执行建议（不是裸错误码）', async function () {
  const res = await toggle({ id: 'cloudflare', enabled: true })
  if (res.status !== 409) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 200))
  if (!/安装|cloudflared/.test(res.json.reason)) throw new Error('reason=' + res.json.reason)
  return res.json.reason.slice(0, 70)
})

await check('GET 仍然可用（客户端降级路径不受影响）', async function () {
  const res = await call(gwPort, 'GET', '/api/access/routes', { cookie })
  if (res.status !== 200) throw new Error('status=' + res.status)
  if (!Array.isArray(res.json.routes) || res.json.routes.length < 5) throw new Error('routes=' + JSON.stringify(res.json.routes && res.json.routes.length))
  return 'routes=' + res.json.routes.length
})

await check('开关后触发探测：开启 custom 后卡片 reachable=true 且带延迟', async function () {
  const res = await toggle({ id: 'custom', enabled: true })
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 200))
  if (res.json.route.reachable !== true) throw new Error('route=' + JSON.stringify(res.json.route))
  if (typeof res.json.route.latencyMs !== 'number') throw new Error('latencyMs 不是数字：' + res.json.route.latencyMs)
  return 'reachable + ' + res.json.route.latencyMs + 'ms'
})

// t18：面板管理面鉴权回归（无头 401 结构化 / 带头 200 / 非回环 Origin 也拒）
await check('/api/access/routes 缺 x-dsh-panel 时返回 401 且是结构化 PANEL_UNAUTHORIZED', async function () {
  const res = await call(gwPort, 'GET', '/api/access/routes', { headers: { 'x-dsh-panel': '' } })
  if (res.status !== 401) throw new Error('status=' + res.status)
  if (!res.json || res.json.code !== 'PANEL_UNAUTHORIZED') throw new Error('body=' + String(res.text).slice(0, 120))
  return '401 ' + res.json.code
})
await check('/api/access/routes 带 x-dsh-panel 时正常 200', async function () {
  const res = await call(gwPort, 'GET', '/api/access/routes')
  if (res.status !== 200) throw new Error('status=' + res.status + ' body=' + String(res.text).slice(0, 100))
  return 'len=' + res.text.length
})
await check('/api/access/routes 带面板头但 Origin 非回环仍返回 401', async function () {
  const res = await call(gwPort, 'GET', '/api/access/routes', { headers: { origin: 'https://evil.example' } })
  if (res.status !== 401) throw new Error('status=' + res.status)
  return '401'
})

await instance.stop()
await new Promise(function (resolve) {
  try { upstream.closeAllConnections && upstream.closeAllConnections() } catch {}
  upstream.close(function () { resolve() })
  setTimeout(resolve, 1500)
})

const failed = results.filter(function (item) { return !item.ok })
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' 通过\n')
if (failed.length) {
  for (const item of failed) process.stdout.write('FAILED: ' + item.name + ' — ' + item.detail + '\n')
  process.exit(1)
}
process.exit(0)

