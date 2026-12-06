#!/usr/bin/env node
// dsh-web-remote / scripts/verify-connect-api.mjs
// p17 自检：GET/POST /api/access/connect（一键连接状态机接口）。
// 用假 tailscale / cloudflared 桩走完整链路：状态形状 → login 出 authUrl → 2s 轮询到 ready →
// cancel 回 needs-login 且无残留 → logout 删 cert.pem → 串行化 → 未安装分支 → 错误人话。
// 运行：node scripts/verify-connect-api.mjs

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
  try { record(name, true, await withTimeout(fn(), 30000, name)) }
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

// ---- 假 CLI（与 test/auth-selftest.mjs 同一套桩，独立目录避免互相污染）---------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-connect-'))
const binDir = path.join(root, 'bin')
const fakeState = path.join(root, 'fake')
const cfHome = path.join(root, 'cloudflared')
const home = path.join(root, 'dsh-home')
for (const dir of [binDir, fakeState, cfHome, home]) fs.mkdirSync(dir, { recursive: true })
fs.writeFileSync(path.join(home, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "' + crypto.randomBytes(48).toString('base64url') + '"\n')

const fakeCli = path.join(binDir, 'fake-cli.mjs')
fs.writeFileSync(fakeCli, [
  "import fs from 'node:fs'",
  "import path from 'node:path'",
  'const dir = process.env.FAKE_STATE_DIR',
  'const role = process.argv[2]',
  'const args = process.argv.slice(3)',
  "const log = function (line) { fs.appendFileSync(path.join(dir, 'calls.log'), line + String.fromCharCode(10)) }",
  "log('pid:' + process.pid + ' ' + role + ' ' + args.join(' '))",
  "if (role === 'tailscale') {",
  "  if (args[0] === 'version') { console.log('1.78.0'); process.exit(0) }",
  "  if (args[0] === 'status') {",
  "    const file = path.join(dir, 'ts-status.json')",
  "    console.log(fs.existsSync(file) ? fs.readFileSync(file, 'utf8') : '{\"BackendState\":\"NeedsLogin\"}')",
  '    process.exit(0)',
  '  }',
  "  if (args[0] === 'up') { console.log('To authenticate, visit: https://login.tailscale.com/a/connect' + process.pid); setInterval(function () {}, 1000); throw new Error('never') }",
  "  if (args[0] === 'serve' || args[0] === 'funnel' || args[0] === 'logout') { process.exit(0) }",
  '  process.exit(3)',
  '}',
  "if (role === 'cloudflared') {",
  "  if (args[0] === '--version') { console.log('cloudflared version 2024.12.0'); process.exit(0) }",
  "  if (args[0] === 'tunnel' && args[1] === 'login') {",
  "    console.log('https://dash.cloudflare.com/argotunnel?callback=connect' + process.pid)",
  '    setInterval(function () {}, 1000)',
  '    throw new Error(\'never\')',
  '  }',
  "  if (args[0] === 'tunnel' && args.indexOf('--url') !== -1) {",
  "    console.log('|  https://connect-fake.trycloudflare.com   |')",
  '    setInterval(function () {}, 1000)',
  '    throw new Error(\'never\')',
  '  }',
  '  process.exit(3)',
  '}',
  'process.exit(4)',
].join('\n') + '\n')

function writeShim(name) {
  if (process.platform === 'win32') {
    const file = path.join(binDir, name + '.cmd')
    fs.writeFileSync(file, '@echo off\r\n"' + process.execPath + '" "' + fakeCli + '" ' + name + ' %*\r\n')
    return file
  }
  const file = path.join(binDir, name)
  fs.writeFileSync(file, '#!/bin/sh\nexec "' + process.execPath + '" "' + fakeCli + '" ' + name + ' "$@"\n', { mode: 0o755 })
  return file
}
const tsBin = writeShim('tailscale')
const cfBin = writeShim('cloudflared')

process.env.DSH_HOME = home
process.env.FAKE_STATE_DIR = fakeState
process.env.DSH_ACCESS_CONSOLE_TAILSCALE_BIN = tsBin
process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN = cfBin
process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_HOME = cfHome
fs.writeFileSync(path.join(fakeState, 'ts-status.json'), '{"BackendState":"NeedsLogin"}')

function calls() {
  try { return fs.readFileSync(path.join(fakeState, 'calls.log'), 'utf8').trim().split(/\r?\n/) } catch { return [] }
}
function pids() {
  return calls().filter(function (line) { return line.indexOf('pid:') === 0 })
    .map(function (line) { return Number(line.slice(4).split(' ')[0]) })
    .filter(function (pid) { return Number.isFinite(pid) && pid > 0 })
}
function alive(pid) { try { process.kill(pid, 0); return true } catch { return false } }
function upRuns() { return calls().filter(function (line) { return /tailscale up$/.test(line) }).length }

const dshPort = await freePort()
const upstream = http.createServer(function (req, res) { res.writeHead(200); res.end('dsh') })
await new Promise(function (resolve) { upstream.listen(dshPort, '127.0.0.1', resolve) })
const gwPort = await freePort()
const KEY = 'connect-test-' + crypto.randomBytes(8).toString('hex')
const instance = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 500, refreshMs: 30000 },
  access: { key: KEY },
  routes: { 'tailnet-direct': { enabled: false, bin: tsBin }, cloudflare: { enabled: false, bin: cfBin } },
})
await instance.start()
const grant = await call(gwPort, 'GET', '/?k=' + KEY)
const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]
const connect = function (method, body) { return call(gwPort, method, '/api/access/connect', { cookie, body }) }
const state = async function (kind) {
  const res = await connect('GET')
  return res.json.providers[kind]
}

await check('GET：两个 provider 的 State 形状（6 个字段）+ 初始 needs-login', async function () {
  const res = await connect('GET')
  if (res.status !== 200) throw new Error('status=' + res.status)
  const providers = res.json.providers
  if (!providers.tailscale || !providers.cloudflare) throw new Error('缺 provider：' + res.text.slice(0, 120))
  for (const key of ['state', 'detail', 'authUrl', 'authExpiresAt', 'installUrl', 'version']) {
    if (!(key in providers.tailscale)) throw new Error('State 缺字段 ' + key)
  }
  if (providers.tailscale.state !== 'needs-login') throw new Error('ts state=' + providers.tailscale.state)
  if (!providers.tailscale.version) throw new Error('缺 version')
  return 'ts=' + providers.tailscale.state + ' v' + providers.tailscale.version + ' cf=' + providers.cloudflare.state
})

await check('POST login(tailscale)：authorizing + authUrl + authExpiresAt', async function () {
  const res = await connect('POST', { kind: 'tailscale', action: 'login' })
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 200))
  const ts = res.json.providers.tailscale
  if (ts.state !== 'authorizing') throw new Error('state=' + ts.state + ' detail=' + ts.detail)
  if (!/login\.tailscale\.com\/a\//.test(String(ts.authUrl))) throw new Error('authUrl=' + ts.authUrl)
  if (!(ts.authExpiresAt > Date.now())) throw new Error('authExpiresAt=' + ts.authExpiresAt)
  return 'authorizing + ' + ts.authUrl.slice(0, 40) + '… expires in ' + Math.round((ts.authExpiresAt - Date.now()) / 1000) + 's'
})

await check('GET 反映最新状态（authorizing），不阻塞', async function () {
  const ts = await state('tailscale')
  if (ts.state !== 'authorizing') throw new Error('state=' + ts.state)
  return 'authorizing 持续可见'
})

await check('后台 2s 轮询：桩翻 Running 后 GET 变 ready', async function () {
  fs.writeFileSync(path.join(fakeState, 'ts-status.json'), '{"BackendState":"Running"}')
  await waitUntil(async function () { return (await state('tailscale')).state === 'ready' }, 10000, 'ready')
  const ts = await state('tailscale')
  if (ts.authExpiresAt !== null) throw new Error('ready 之后 authExpiresAt 应为 null')
  return 'ready（轮询推进，无需再点）'
})

await check('串行化：两个并发 login 只起一个 up 进程', async function () {
  fs.writeFileSync(path.join(fakeState, 'ts-status.json'), '{"BackendState":"NeedsLogin"}')
  await connect('POST', { kind: 'tailscale', action: 'refresh' })
  const before = upRuns()
  await Promise.all([
    connect('POST', { kind: 'tailscale', action: 'login' }),
    connect('POST', { kind: 'tailscale', action: 'login' }),
  ])
  const delta = upRuns() - before
  if (delta !== 1) throw new Error('up 被启动 ' + delta + ' 次')
  return '并发两次 login → up 启动 ' + delta + ' 次'
})

await check('POST cancel：回到 needs-login，且不残留子进程', async function () {
  const res = await connect('POST', { kind: 'tailscale', action: 'cancel' })
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 200))
  const ts = res.json.providers.tailscale
  if (ts.state !== 'needs-login') throw new Error('state=' + ts.state + ' detail=' + ts.detail)
  if (ts.authUrl !== null) throw new Error('cancel 之后还留着 authUrl')
  // 子进程退出是异步的：固定 sleep 1200ms 在机器繁忙/Windows taskkill 收树时不够，
  // 会偶发把「马上要退出的进程」误判成残留。轮询到 5s 仍活着才算真残留（不是放宽断言）。
  let survivors = pids().filter(alive)
  for (let i = 0; i < 25 && survivors.length; i++) { await sleep(200); survivors = pids().filter(alive) }
  if (survivors.length) throw new Error('残留进程：' + survivors.join(','))
  return 'needs-login + 0 残留'
})

await check('POST login(cloudflare)：dash 授权 URL → 写 cert.pem 后 GET 变 ready', async function () {
  const login = await connect('POST', { kind: 'cloudflare', action: 'login' })
  if (login.status !== 200) throw new Error('status=' + login.status + ' ' + login.text.slice(0, 200))
  const cf = login.json.providers.cloudflare
  if (cf.state !== 'authorizing' || !/dash\.cloudflare\.com\/argotunnel\?callback=/.test(String(cf.authUrl))) {
    throw new Error('cf=' + JSON.stringify(cf))
  }
  fs.writeFileSync(path.join(cfHome, 'cert.pem'), 'FAKE CERT')
  await waitUntil(async function () { return (await state('cloudflare')).state === 'ready' }, 12000, 'cloudflare ready')
  return 'ready + ' + String((await state('cloudflare')).detail).slice(0, 40)
})

await check('POST logout(cloudflare)：接口直接执行（确认在客户端），删 cert.pem 回 needs-login', async function () {
  const res = await connect('POST', { kind: 'cloudflare', action: 'logout' })
  if (res.status !== 200) throw new Error('status=' + res.status + ' ' + res.text.slice(0, 200))
  if (fs.existsSync(path.join(cfHome, 'cert.pem'))) throw new Error('cert.pem 还在')
  if (res.json.providers.cloudflare.state !== 'needs-login') throw new Error('state=' + res.json.providers.cloudflare.state)
  return 'needs-login + cert.pem 已删'
})

await check('未安装分支：state=not-installed + installUrl（人话，不是裸错误码）', async function () {
  const saved = process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN
  delete process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN
  try {
    const res = await connect('POST', { kind: 'cloudflare', action: 'refresh' })
    if (res.status !== 200) throw new Error('status=' + res.status)
    const cf = res.json.providers.cloudflare
    if (cf.state !== 'not-installed') throw new Error('state=' + cf.state + ' detail=' + cf.detail)
    if (!/cloudflared/.test(String(cf.installUrl))) throw new Error('installUrl=' + cf.installUrl)
    return 'not-installed + ' + cf.installUrl
  } finally {
    process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN = saved
    await connect('POST', { kind: 'cloudflare', action: 'refresh' })
  }
})

await check('错误面：未知 kind / 未知 action / 非 JSON / 405 全部人话', async function () {
  const badKind = await connect('POST', { kind: 'wireguard', action: 'login' })
  if (badKind.status !== 400 || badKind.json.error !== 'UNKNOWN_KIND') throw new Error('badKind=' + JSON.stringify(badKind.json))
  const badAction = await connect('POST', { kind: 'tailscale', action: 'reboot' })
  if (badAction.status !== 400 || badAction.json.error !== 'UNKNOWN_ACTION') throw new Error('badAction=' + JSON.stringify(badAction.json))
  const badJson = await connect('POST', '{oops')
  if (badJson.status !== 400 || !/合法 JSON/.test(badJson.json.detail)) throw new Error('badJson=' + JSON.stringify(badJson.json))
  const wrongMethod = await call(gwPort, 'PUT', '/api/access/connect', { cookie, body: {} })
  if (wrongMethod.status !== 405) throw new Error('put status=' + wrongMethod.status)
  return '400×3 + 405, detail 都是人话'
})

await check('退出后无残留（dispose 清掉 up / login 子进程）', async function () {
  await connect('POST', { kind: 'tailscale', action: 'login' })
  // t27/P1：pair 与 auth-* 是「已授权放行、未授权必须过面板闸」的混合闸 ——
  // 公开模式下无头就能拿一次性交接令牌（?t=…）绕过钥匙，这条必须钉住。
  await check('pair 无头 → 401 且 body 不含交接令牌/配对 URL（t27/P1）', async function () {
    const res = await call(gwPort, 'GET', '/api/access/pair', { headers: { 'x-dsh-panel': '' } })
    if (res.status !== 401) throw new Error('status=' + res.status)
    if (res.text.indexOf('"token"') >= 0 || res.text.indexOf('?t=') >= 0) throw new Error('body 里出现了令牌：' + res.text.slice(0, 100))
    if (!res.json || res.json.code !== 'PANEL_UNAUTHORIZED') throw new Error('body=' + res.text.slice(0, 100))
    return '401 ' + res.json.code
  })
  await check('pair 带面板头 → 200（面板自身照常可用）', async function () {
    const res = await call(gwPort, 'GET', '/api/access/pair')
    if (res.status !== 200) throw new Error('status=' + res.status)
    return 'len=' + res.text.length
  })
  // 「带 LAN cookie 也放行」这条需要 private 模式（public 模式下不会有 cookie），
  // 由 scripts/verify-bootstrap.mjs（public:false + 真 cookie）覆盖，这里不重复造实例。
  await check('auth-state 无头 → 401、带头 → 200（auth-* 同一道混合闸）', async function () {
    const no = await call(gwPort, 'GET', '/api/access/auth-state', { headers: { 'x-dsh-panel': '' } })
    const yes = await call(gwPort, 'GET', '/api/access/auth-state')
    if (no.status !== 401) throw new Error('无头 status=' + no.status)
    if (yes.status !== 200) throw new Error('带头 status=' + yes.status)
    return '401/200'
  })

  // t18：面板管理面鉴权回归（无头 401 结构化 / 带头 200 / 非回环 Origin 也拒）
await check('/api/access/connect 缺 x-dsh-panel 时返回 401 且是结构化 PANEL_UNAUTHORIZED', async function () {
  const res = await call(gwPort, 'GET', '/api/access/connect', { headers: { 'x-dsh-panel': '' } })
  if (res.status !== 401) throw new Error('status=' + res.status)
  if (!res.json || res.json.code !== 'PANEL_UNAUTHORIZED') throw new Error('body=' + String(res.text).slice(0, 120))
  return '401 ' + res.json.code
})
await check('/api/access/connect 带 x-dsh-panel 时正常 200', async function () {
  const res = await call(gwPort, 'GET', '/api/access/connect')
  if (res.status !== 200) throw new Error('status=' + res.status + ' body=' + String(res.text).slice(0, 100))
  return 'len=' + res.text.length
})
await check('/api/access/connect 带面板头但 Origin 非回环仍返回 401', async function () {
  const res = await call(gwPort, 'GET', '/api/access/connect', { headers: { origin: 'https://evil.example' } })
  if (res.status !== 401) throw new Error('status=' + res.status)
  return '401'
})

await instance.stop()
  // 子进程退出是异步的：固定 sleep 1800ms 在机器繁忙时不够（run-all 串行跑到这里就撞过 1 次残留）。
  // 改成轮询到 5s，仍不退出才算真残留 —— 这是收尾等待，不是放宽断言。
  let survivors = pids().filter(alive)
  for (let i = 0; i < 25 && survivors.length; i++) { await sleep(200); survivors = pids().filter(alive) }
  if (survivors.length) throw new Error('残留：' + survivors.join(','))
  return 'stop 后 0 残留（共检查 ' + pids().length + ' 个 pid）'
})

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

