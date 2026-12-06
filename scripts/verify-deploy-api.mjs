#!/usr/bin/env node
// dsh-web-remote / scripts/verify-deploy-api.mjs
// p20 自检：GET/POST /api/access/deploy（部署编排契约）。
// 覆盖：failureCode 六值映射、GET ?route= 状态视图、start 到 ready、幂等、cancel→idle+杀进程、路由 payload 字段、405/400/404。
// 运行：node scripts/verify-deploy-api.mjs

import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createAccessConsole, failureCodeOf, FAILURE_CODES } from '../lib/index.js'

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
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms) }) }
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

// ---- 假 cloudflared ---------------------------------------------------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-deploy-api-'))
const binDir = path.join(root, 'bin')
const fakeState = path.join(root, 'fake')
const cfHome = path.join(root, 'cloudflared')
const home = path.join(root, 'dsh-home')
for (const dir of [binDir, fakeState, cfHome, home]) fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(home, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "' + crypto.randomBytes(48).toString('base64url') + '"\n')
fs.writeFileSync(path.join(cfHome, 'cert.pem'), 'FAKE CERT')

const fakeCli = path.join(binDir, 'fake-cloudflared.mjs')
fs.writeFileSync(fakeCli, [
  "import fs from 'node:fs'",
  "import path from 'node:path'",
  'const dir = process.env.FAKE_STATE_DIR',
  'const args = process.argv.slice(2)',
  "const mode = fs.existsSync(path.join(dir, 'mode')) ? fs.readFileSync(path.join(dir, 'mode'), 'utf8').trim() : 'normal'",
  "fs.appendFileSync(path.join(dir, 'calls.log'), 'pid:' + process.pid + ' ' + args.join(' ') + String.fromCharCode(10))",
  "if (args[0] === '--version') { console.log('cloudflared version 2024.12.0'); process.exit(0) }",
  "if (args[0] === 'tunnel' && args[1] === 'login') { console.log('https://dash.cloudflare.com/argotunnel?callback=fake'); await new Promise(function () {}) }",
  "if (args.indexOf('--url') !== -1) {",
  "  if (mode === 'silent') { await new Promise(function () {}) }",
  "  console.log('|  https://deploy-fake.trycloudflare.com   |')",
  '  await new Promise(function () {})',
  '}',
  "if (args[0] === 'tunnel' && (args[1] === 'create' || args[1] === 'route')) { process.exit(0) }",
  'process.exit(3)',
].join('\n') + '\n')

function writeShim(name) {
  if (process.platform === 'win32') {
    const file = path.join(binDir, name + '.cmd')
    fs.writeFileSync(file, '@echo off\r\n"' + process.execPath + '" "' + fakeCli + '" %*\r\n')
    return file
  }
  const file = path.join(binDir, name)
  fs.writeFileSync(file, '#!/bin/sh\nexec "' + process.execPath + '" "' + fakeCli + '" "$@"\n', { mode: 0o755 })
  return file
}
const cfBin = writeShim('cloudflared')

process.env.DSH_HOME = home
process.env.FAKE_STATE_DIR = fakeState
process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN = cfBin
process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_HOME = cfHome
// 离线机器上没法真解析 *.trycloudflare.com：只把「探测」这一步打桩，其余（起进程/抓 URL/交付）走真代码
process.env.DSH_ACCESS_CONSOLE_PROBE_STUB = 'ok'

function calls() {
  try { return fs.readFileSync(path.join(fakeState, 'calls.log'), 'utf8').trim().split(/\r?\n/) } catch { return [] }
}
function pids() {
  return calls().filter(function (line) { return line.indexOf('pid:') === 0 })
    .map(function (line) { return Number(line.slice(4).split(' ')[0]) })
    .filter(function (pid) { return Number.isFinite(pid) && pid > 0 })
}
function alive(pid) { try { process.kill(pid, 0); return true } catch { return false } }
function urlRuns() { return calls().filter(function (line) { return line.indexOf('--url') !== -1 }).length }

const dshPort = await freePort()
const upstream = http.createServer(function (req, res) { res.writeHead(200); res.end('dsh') })
await new Promise(function (resolve) { upstream.listen(dshPort, '127.0.0.1', resolve) })
const gwPort = await freePort()
const KEY = 'deploy-test-' + crypto.randomBytes(8).toString('hex')
const instance = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 500, refreshMs: 30000 },
  access: { key: KEY },
  routes: { cloudflare: { enabled: false, bin: cfBin } },
})
await instance.start()
const grant = await call(gwPort, 'GET', '/?k=' + KEY)
const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]
const deploy = function (method, query, body) {
  return call(gwPort, method, '/api/access/deploy' + (query || ''), { cookie, body })
}

await check('failureCode 只有六个值，内部码按表折算', async function () {
  const cases = [
    ['RATE_LIMITED', 'RATE_LIMITED'],
    ['TOO_MANY_REQUESTS', 'RATE_LIMITED'],
    ['AUTH_REQUIRED', 'NEEDS_AUTH'],
    ['CERT_MISSING', 'NEEDS_AUTH'],
    ['INSTALL_UNSUPPORTED', 'NOT_INSTALLED'],
    ['DOWNLOAD_TOO_LARGE', 'NOT_INSTALLED'],
    ['ROUTE_PORT_BUSY', 'PORT_CONFLICT'],
    ['EACCES', 'PERMISSION'],
    ['WHATEVER_HAPPENED', 'UNKNOWN'],
    ['DEPLOY_CANCELLED', ''],
  ]
  for (const [input, expected] of cases) {
    const got = failureCodeOf(input)
    if (got !== expected) throw new Error(input + ' → ' + got + '，期望 ' + expected)
    if (got && FAILURE_CODES.indexOf(got) === -1) throw new Error(input + ' → ' + got + ' 不在枚举里')
  }
  return cases.length + ' 条映射全部落在 ' + FAILURE_CODES.join('/')
})

await check('GET ?route=cloudflare：初始 idle + nextStep，形状符合契约', async function () {
  const res = await deploy('GET', '?route=cloudflare')
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 160))
  const body = res.json
  for (const key of ['stage', 'detail', 'failureCode', 'url', 'qr', 'dependency', 'stable', 'nextStep']) {
    if (!(key in body)) throw new Error('缺字段 ' + key)
  }
  if (body.stage !== 'idle') throw new Error('stage=' + body.stage)
  if (body.failureCode !== '') throw new Error('failureCode=' + body.failureCode)
  return 'stage=idle nextStep=' + String(body.nextStep).slice(0, 24)
})

await check('GET ?route=nope：404 + failureCode=UNKNOWN + 可部署列表', async function () {
  const res = await deploy('GET', '?route=nope')
  if (res.status !== 404) throw new Error('status=' + res.status)
  if (res.json.failureCode !== 'UNKNOWN') throw new Error('failureCode=' + res.json.failureCode)
  if (!Array.isArray(res.json.deployable)) throw new Error('缺 deployable')
  return '404 + UNKNOWN + deployable=' + res.json.deployable.join('/')
})

await check('POST start：跑到 ready，给 url/qr/stable/nextStep', async function () {
  const res = await deploy('POST', '', { route: 'cloudflare', action: 'start' })
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 200))
  const body = res.json
  if (body.stage !== 'ready') throw new Error('stage=' + body.stage + ' detail=' + body.detail)
  if (!/trycloudflare\.com/.test(String(body.url))) throw new Error('url=' + body.url)
  if (!body.qr || !body.qr.svg || !body.qr.pngDataUrl) throw new Error('缺二维码')
  if (body.stable !== false) throw new Error('quick tunnel 的 stable 应为 false')
  if (body.failureCode !== '') throw new Error('failureCode=' + body.failureCode)
  if (!body.nextStep) throw new Error('缺 nextStep')
  return 'ready ' + String(body.url).slice(0, 44) + '… stable=false'
})

await check('GET 反映 ready（状态粘住，不因一次查询丢）', async function () {
  const res = await deploy('GET', '?route=cloudflare')
  if (res.json.stage !== 'ready') throw new Error('stage=' + res.json.stage)
  return 'stage=ready url=' + String(res.json.url).slice(0, 32) + '…'
})

await check('线路 payload 带 deploy/failureCode 字段', async function () {
  const res = await call(gwPort, 'GET', '/api/access/routes', { cookie })
  const card = res.json.routes.find(function (item) { return item.id === 'cloudflare' })
  if (!card) throw new Error('没有 cloudflare 卡片')
  if (!('failureCode' in card)) throw new Error('缺 failureCode')
  return 'cloudflare.failureCode=' + JSON.stringify(card.failureCode)
})

await check('幂等：并发两次 start 只起一个隧道进程', async function () {
  // 先让状态回到可重新部署：cancel 清 job/last
  await deploy('POST', '', { route: 'cloudflare', action: 'cancel' })
  const before = urlRuns()
  const [a, b] = await Promise.all([
    deploy('POST', '', { route: 'cloudflare', action: 'start' }),
    deploy('POST', '', { route: 'cloudflare', action: 'start' }),
  ])
  const delta = urlRuns() - before
  if (a.status !== 200 || b.status !== 200) throw new Error('status=' + a.status + '/' + b.status)
  if (delta !== 1) throw new Error('隧道进程起了 ' + delta + ' 个')
  const flags = [a.json.alreadyRunning === true, b.json.alreadyRunning === true].filter(Boolean).length
  return '进程增量 1，alreadyRunning 标记 ' + flags + ' 个'
})

await check('cancel：立即中断并回 idle，子进程被清掉', async function () {
  fs.writeFileSync(path.join(fakeState, 'mode'), 'silent')
  try {
    const started = deploy('POST', '', { route: 'cloudflare', action: 'start' })
    await sleep(600)
    const before = pids()
    const cancel = await deploy('POST', '', { route: 'cloudflare', action: 'cancel' })
    if (cancel.status !== 200) throw new Error('cancel status=' + cancel.status)
    if (cancel.json.stage !== 'idle') throw new Error('cancel 后 stage=' + cancel.json.stage)
    if (!/取消/.test(String(cancel.json.detail))) throw new Error('detail=' + cancel.json.detail)
    await started.catch(function () {})
    await sleep(1200)
    const survivors = before.filter(alive)
    if (survivors.length) throw new Error('残留进程：' + survivors.join(','))
    return 'stage=idle，' + before.length + ' 个 pid 全部回收'
  } finally {
    fs.writeFileSync(path.join(fakeState, 'mode'), 'normal')
  }
})

await check('错误面：PUT 405 + Allow；POST 缺 route 400；非 JSON 400', async function () {
  const put = await call(gwPort, 'PUT', '/api/access/deploy', { cookie, body: {} })
  if (put.status !== 405) throw new Error('put=' + put.status)
  if (String(put.headers.allow || '').indexOf('POST') === -1) throw new Error('allow=' + put.headers.allow)
  const noRoute = await deploy('POST', '', { action: 'start' })
  if (noRoute.status !== 400) throw new Error('noRoute=' + noRoute.status + ' ' + noRoute.text.slice(0, 120))
  const badJson = await deploy('POST', '', '{oops')
  if (badJson.status !== 400) throw new Error('badJson=' + badJson.status)
  return '405 + 400 + 400'
})

// t18：面板管理面鉴权回归（无头 401 结构化 / 带头 200 / 非回环 Origin 也拒）
await check('/api/access/deploy 缺 x-dsh-panel 时返回 401 且是结构化 PANEL_UNAUTHORIZED', async function () {
  const res = await call(gwPort, 'GET', '/api/access/deploy', { headers: { 'x-dsh-panel': '' } })
  if (res.status !== 401) throw new Error('status=' + res.status)
  if (!res.json || res.json.code !== 'PANEL_UNAUTHORIZED') throw new Error('body=' + String(res.text).slice(0, 120))
  return '401 ' + res.json.code
})
await check('/api/access/deploy 带 x-dsh-panel 时正常 200', async function () {
  const res = await call(gwPort, 'GET', '/api/access/deploy')
  if (res.status !== 200) throw new Error('status=' + res.status + ' body=' + String(res.text).slice(0, 100))
  return 'len=' + res.text.length
})
await check('/api/access/deploy 带面板头但 Origin 非回环仍返回 401', async function () {
  const res = await call(gwPort, 'GET', '/api/access/deploy', { headers: { origin: 'https://evil.example' } })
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

