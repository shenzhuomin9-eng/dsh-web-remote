// dsh-web-remote / test/auth-selftest.mjs
// 授权编排（REQUIREMENTS 第 10 节）端到端自测：假 tailscale / cloudflared 桩 → 真状态机 → 真网关 API。
// 运行：node test/auth-selftest.mjs

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createAccessConsole, detectBinary } from '../lib/index.js'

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
    // 面板管理面（auth-* 等）从 t27 起要求 x-dsh-panel:1；面板前端本来就这么发。
    // 要测「无头」时显式传 headers:{'x-dsh-panel':''} 覆盖。
    const headers = Object.assign({ 'x-dsh-panel': '1' }, opts.headers)
    if (opts.cookie) headers.cookie = opts.cookie
    const body = opts.body ? JSON.stringify(opts.body) : null
    if (body) headers['content-length'] = String(Buffer.byteLength(body))
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () { resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }) })
    })
    req.on('error', reject)
    if (body) req.end(body)
    else req.end()
  })
}

// ---- 假 CLI + 状态目录 -------------------------------------------------------
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-auth-'))
const binDir = path.join(root, 'bin')
const stateDir = path.join(root, 'fake')
const cfHome = path.join(root, 'cloudflared')
const home = path.join(root, 'dsh-home')
for (const dir of [binDir, stateDir, cfHome, home]) fs.mkdirSync(dir, { recursive: true })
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
  "  if (args[0] === 'up') { console.log('To authenticate, visit: https://login.tailscale.com/a/fakeup123'); setInterval(function () {}, 1000); throw new Error('never') }",
  "  if (args[0] === 'serve' || args[0] === 'funnel') { console.log('ok'); process.exit(0) }",
  "  if (args[0] === 'logout') { process.exit(0) }",
  '  process.exit(3)',
  '}',
  "if (role === 'cloudflared') {",
  "  if (args[0] === '--version') { console.log('cloudflared version 2024.12.0'); process.exit(0) }",
  "  if (args[0] === 'tunnel' && args[1] === 'login') {",
  "    console.log('Please open the following URL and log in:')",
  "    console.log('https://dash.cloudflare.com/argotunnel?callback=fakecallback')",
  '    setInterval(function () {}, 1000)',
  '    throw new Error(\'never\')',
  '  }',
  "  if (args[0] === 'tunnel' && args.indexOf('--url') !== -1) {",
  "    console.log('+------------------------------------------+')",
  "    console.log('|  https://fake-abc123.trycloudflare.com   |')",
  "    console.log('+------------------------------------------+')",
  '    setInterval(function () {}, 1000)',
  '    throw new Error(\'never\')',
  '  }',
  "  if (args[0] === 'tunnel' && args[1] === 'create') { console.log('Created tunnel'); process.exit(0) }",
  "  if (args[0] === 'tunnel' && args[1] === 'route') { console.log('ok'); process.exit(0) }",
  "  if (args[0] === 'tunnel' && args[1] === 'run') { setInterval(function () {}, 1000); throw new Error('never') }",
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
process.env.FAKE_STATE_DIR = stateDir
process.env.DSH_ACCESS_CONSOLE_TAILSCALE_BIN = tsBin
process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN = cfBin
process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_HOME = cfHome
fs.writeFileSync(path.join(stateDir, 'ts-status.json'), '{"BackendState":"NeedsLogin"}')

function calls() {
  try { return fs.readFileSync(path.join(stateDir, 'calls.log'), 'utf8').trim().split(/\r?\n/) } catch { return [] }
}
function pids() {
  return calls().filter(function (line) { return line.indexOf('pid:') === 0 })
    .map(function (line) { return Number(line.slice(4).split(' ')[0]) })
    .filter(function (pid) { return Number.isFinite(pid) && pid > 0 })
}
function alive(pid) {
  try { process.kill(pid, 0); return true } catch { return false }
}

// ---- 假 DSH + 真网关 ---------------------------------------------------------
const dshPort = await freePort()
const upstream = http.createServer(function (req, res) {
  res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
  res.end('<html>dsh</dsh>')
})
await new Promise(function (resolve) { upstream.listen(dshPort, '127.0.0.1', resolve) })

const gwPort = await freePort()
const KEY = 'auth-test-' + crypto.randomBytes(8).toString('hex')
const instance = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 500, refreshMs: 30000 },
  access: { key: KEY },
  routes: {
    'tailnet-direct': { enabled: true, bin: tsBin, servePort: 8443 },
    'tailnet-funnel': { enabled: false },
    cloudflare: { enabled: true, bin: cfBin },
  },
})
await instance.start()
const auth = instance.auth

// 一条总能探通的线路，用来验证「授权完成后自动选路」确实拿到结果（而不是空表）。
instance.routes.add({
  id: 'custom',
  title: '自测线路',
  enabled: function () { return true },
  probeUrl: function () { return 'http://127.0.0.1:' + gwPort + '/ping' },
  entryUrl: function () { return 'http://127.0.0.1:' + gwPort + '/?t=' + instance.handoff.sign('custom') },
  start: function () { return Promise.resolve() },
  stop: function () { return Promise.resolve() },
  status: function () { return { up: true, detail: 'selftest', public: false } },
})

// ---- 断言 -------------------------------------------------------------------
await check('detectBinary：二进制缺失时给安装链接而不是抛错', async function () {
  const missing = await detectBinary({ name: 'tailscale', envVar: 'DSH_ACCESS_CONSOLE_NOPE', binDir: path.join(root, 'nope'), versionArgs: ['version'] })
  // 本机可能真装了 tailscale；这里只断言「找不到时必须带 hint」这条契约
  if (missing.found) return '本机装了 tailscale，跳过缺失分支'
  assert.equal(missing.found, false)
  assert.ok(missing.hint && missing.hint.url, '缺少安装链接')
  return 'hint=' + missing.hint.url
})

await check('初始探测：tailscale=needs-login，cloudflare=needs-login（无 cert.pem）', async function () {
  const snap = await auth.refresh()
  const ts = snap.providers.tailscale
  const cf = snap.providers.cloudflare
  assert.equal(ts.state, 'needs-login', 'ts state=' + ts.state + ' detail=' + ts.detail)
  assert.equal(cf.state, 'needs-login', 'cf state=' + cf.state + ' detail=' + cf.detail)
  assert.ok(ts.binary.found && ts.binary.path, 'tailscale 二进制没找到')
  assert.ok(cf.binary.found, 'cloudflared 二进制没找到')
  return 'ts=' + ts.state + ' cf=' + cf.state
})

await check('二进制真的缺失时：state=not-installed + 安装链接，且不连累其它线路', async function () {
  // 这台机器上 cloudflared 没装，正好用来验 10.5 第 4 条的真实分支。
  const saved = process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN
  delete process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN
  try {
    const snap = await auth.refresh()
    const cf = snap.providers.cloudflare
    assert.equal(cf.state, 'not-installed', 'state=' + cf.state + ' detail=' + cf.detail)
    assert.ok(cf.installUrl && cf.installUrl.indexOf('github.com/cloudflare/cloudflared') !== -1, 'installUrl=' + cf.installUrl)
    assert.ok(cf.installCommands && cf.installCommands.win32, '缺平台安装命令')
    assert.notEqual(snap.providers.tailscale.state, 'not-installed', '别的线路被连累了')
    return 'not-installed + ' + cf.installUrl
  } finally {
    process.env.DSH_ACCESS_CONSOLE_CLOUDFLARED_BIN = saved
    await auth.refresh()
  }
})

await check('Tailscale authorize：抓 AuthURL 并进入 authorizing', async function () {
  const snap = await auth.begin('tailscale', {})
  const ts = snap.providers.tailscale
  assert.equal(ts.state, 'authorizing', 'state=' + ts.state + ' detail=' + ts.detail)
  assert.match(String(ts.authUrl || ''), /login\.tailscale\.com\/a\//)
  assert.ok(ts.deadline > Date.now(), 'deadline 未设置')
  return ts.authUrl
})

await check('Tailscale 轮询到 Running → ready 并自动托管 serve 8443', async function () {
  fs.writeFileSync(path.join(stateDir, 'ts-status.json'), '{"BackendState":"Running"}')
  await waitUntil(function () { return auth.providerSnapshot('tailscale').state === 'ready' }, 12000, 'tailscale ready')
  const ts = auth.providerSnapshot('tailscale')
  assert.equal(ts.state, 'ready')
  await waitUntil(function () { return calls().some(function (line) { return line.indexOf('serve --bg --https=8443') !== -1 }) }, 5000, 'serve 调用')
  const serveCall = calls().find(function (line) { return line.indexOf('serve --bg --https=8443') !== -1 })
  assert.ok(serveCall, '没有执行 tailscale serve --bg --https=8443，calls=' + calls().join(' | '))
  assert.ok(Array.isArray(ts.routes) && ts.routes.length === 1 && ts.routes[0].ok === true, 'serve 结果未记录：' + JSON.stringify(ts.routes))
  return 'ready + ' + serveCall.slice(0, 80)
})

await check('授权完成后自动跑一次全线路探测（selection 非空）', async function () {
  await waitUntil(function () { return auth.snapshot().selection !== null }, 6000, 'selection')
  const snap = auth.snapshot()
  assert.ok(snap.selection && Array.isArray(snap.selection.timings), 'selection=' + JSON.stringify(snap.selection))
  assert.ok(snap.selection.timings.length >= 1, 'timings 为空：' + JSON.stringify(snap.selection))
  assert.equal(snap.selection.winner, 'custom', 'winner=' + snap.selection.winner)
  return 'timings=' + snap.selection.timings.length + ' winner=' + snap.selection.winner
})

await check('Cloudflare authorize：抓 dash 授权 URL 并进入 authorizing', async function () {
  const snap = await auth.begin('cloudflare', {})
  const cf = snap.providers.cloudflare
  assert.equal(cf.state, 'authorizing', 'state=' + cf.state + ' detail=' + cf.detail)
  assert.match(String(cf.authUrl || ''), /dash\.cloudflare\.com\/argotunnel\?callback=/)
  return cf.authUrl.slice(0, 60)
})

await check('cert.pem 出现 → ready 并拉起 quick tunnel（拿到 trycloudflare 地址）', async function () {
  fs.writeFileSync(path.join(cfHome, 'cert.pem'), 'FAKE CERT')
  await waitUntil(function () { return auth.providerSnapshot('cloudflare').state === 'ready' }, 15000, 'cloudflare ready')
  await waitUntil(function () {
    const cf = auth.providerSnapshot('cloudflare')
    return cf.entryUrl && cf.entryUrl.indexOf('trycloudflare.com') !== -1
  }, 15000, 'trycloudflare 地址')
  const cf = auth.providerSnapshot('cloudflare')
  assert.match(cf.entryUrl, /https:\/\/fake-abc123\.trycloudflare\.com/)
  const urlCall = calls().find(function (line) { return line.indexOf('--url http://127.0.0.1:' + gwPort) !== -1 })
  assert.ok(urlCall, '没有用网关端口起 tunnel')
  return cf.entryUrl
})

await check('取消授权：状态回落且不留子进程', async function () {
  const before = pids()
  const snap = await auth.cancel('cloudflare')
  assert.match(String(snap.providers.cloudflare.detail), /已取消/)
  // 同「退出后无残留」：taskkill 收树是异步的，固定 1.5s 在繁忙时会误判；轮询到 5s。
  let survivors = before.filter(alive)
  for (let i = 0; i < 25 && survivors.length; i++) { await sleep(200); survivors = before.filter(alive) }
  assert.equal(survivors.length, 0, '还有残留进程：' + survivors.join(','))
  return '取消后 0 残留（检查 ' + before.length + ' 个 pid）'
})

await check('logout 需要二次确认；确认后删除 cert.pem', async function () {
  let rejected = null
  try { await auth.logout('cloudflare', {}) } catch (error) { rejected = error }
  assert.ok(rejected && rejected.code === 'AUTH_CONFIRM_REQUIRED', '没有二次确认就注销了')
  const snap = await auth.logout('cloudflare', { confirm: true })
  assert.equal(fs.existsSync(path.join(cfHome, 'cert.pem')), false, 'cert.pem 没被删除')
  assert.equal(snap.providers.cloudflare.state, 'needs-login')
  return 'confirm 必需 + cert.pem 已删'
})

await check('网关 API：GET /api/access/auth-state 带两个 provider 的状态', async function () {
  const grant = await request(gwPort, 'GET', '/?k=' + KEY)
  const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]
  const res = await request(gwPort, 'GET', '/api/access/auth-state', { cookie })
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.body)
  assert.ok(payload.auth && payload.auth.providers.tailscale && payload.auth.providers.cloudflare)
  assert.ok(Array.isArray(payload.auth.states))
  return 'states=' + payload.auth.states.join('/')
})

await check('网关 API：未知 provider / 方法不对都给出明确错误码', async function () {
  const grant = await request(gwPort, 'GET', '/?k=' + KEY)
  const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]
  const bad = await request(gwPort, 'POST', '/api/access/auth/start', { cookie, body: { provider: 'nope' } })
  assert.equal(bad.status, 400)
  assert.equal(JSON.parse(bad.body).error, 'AUTH_UNKNOWN_PROVIDER')
  const wrongMethod = await request(gwPort, 'GET', '/api/access/auth/start', { cookie })
  assert.equal(wrongMethod.status, 405)
  return '400 AUTH_UNKNOWN_PROVIDER / 405'
})

await check('退出后无残留进程（dispose 杀掉 up 与 tunnel）', async function () {
  const before = pids()
  await instance.stop()
  // 子进程退出是异步的：固定 2s 在机器繁忙/Windows taskkill 收树时不够，会误判残留。
  // 轮询到 5s 仍活着才算真残留（不是放宽断言）。
  let survivors = before.filter(alive)
  for (let i = 0; i < 25 && survivors.length; i++) { await sleep(200); survivors = before.filter(alive) }
  assert.equal(survivors.length, 0, '残留进程：' + survivors.join(','))
  return 'stop 后 0 残留（检查 ' + before.length + ' 个 pid）'
})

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

