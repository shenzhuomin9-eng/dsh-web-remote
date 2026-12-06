// dsh-web-remote / test/deploy-selftest.mjs
// p11 宿主侧自测：便携安装（白名单/大小/可执行校验）+ 一键部署管线（依赖→授权→起线→探测→交付）
// + HTTP API（GET/POST /api/access/deploy）。零外部网络：下载与探测都用本地桩。
// 运行：node test/deploy-selftest.mjs

import assert from 'node:assert/strict'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { assertOfficialUrl, installBinary, planInstall } from '../lib/install.js'
import { DEPLOY_STAGES, createDeployService, failureOf, homeScreenGuide } from '../lib/deploy.js'
import { createGateway } from '../lib/gateway.js'
import { createRouteRegistry, normalizeConfig } from '../lib/index.js'

const results = []
function record(name, ok, detail) {
  results.push({ name, ok, detail: detail || '' })
  process.stdout.write((ok ? 'PASS' : 'FAIL') + ' ' + name + (detail ? ' — ' + detail : '') + '\n')
}
async function check(name, fn) {
  try {
    const detail = await fn()
    record(name, true, typeof detail === 'string' ? detail : '')
  } catch (error) {
    record(name, false, error && error.message ? error.message : String(error))
  }
}
function sleep(ms) { return new Promise(function (resolve) { setTimeout(resolve, ms) }) }
function freePort() {
  return new Promise(function (resolve) {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', function () {
      const port = server.address().port
      server.close(function () { resolve(port) })
    })
  })
}
function request(port, method, pathname, body) {
  return new Promise(function (resolve, reject) {
    const payload = body === undefined ? null : Buffer.from(JSON.stringify(body), 'utf8')
    // 面板口（deploy/entries/cards/health…）信任规则要求 x-dsh-panel:1 —— 面板前端也是这么发的。
    const headers = { 'x-dsh-panel': '1' }
    if (payload) { headers['content-type'] = 'application/json'; headers['content-length'] = String(payload.length) }
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, function (res) {
      const chunks = []
      res.on('data', function (chunk) { chunks.push(chunk) })
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8')
        let json = null
        try { json = JSON.parse(text) } catch {}
        resolve({ status: res.statusCode, json, text })
      })
    })
    req.on('error', reject)
    if (payload) req.write(payload)
    req.end()
  })
}

const root = fs.mkdtempSync(path.join(os.tmpdir(), 'dac-deploy-'))
const binDir = path.join(root, 'bin')
process.env.DSH_HOME = path.join(root, 'dsh-home')
process.env.DSH_ACCESS_CONSOLE_BIN_DIR = binDir

// ---- 桩：一条会真的「起来」的线路 + 一个本地探测服务 ------------------------------
let probePort = 0
const probeServer = http.createServer(function (req, res) {
  if (req.url.indexOf('/rate-limited') === 0) { res.writeHead(429, { 'content-type': 'text/plain' }); return res.end('Too Many Requests') }
  res.writeHead(200, { 'content-type': 'text/plain' }); res.end('pong')
})
await new Promise(function (resolve) { probeServer.listen(0, '127.0.0.1', resolve) })
probePort = probeServer.address().port
const baseUrl = 'http://127.0.0.1:' + probePort

function fakeRoute(overrides) {
  const state = { started: 0, stopped: 0, url: null }
  const route = {
    id: 'cloudflare',
    title: 'Fake Cloudflare',
    kind: 'child',
    public: true,
    addressDynamic: true,
    needsProxy: false,
    enabled: function () { return state.started > 0 },
    probeUrl: function () { return state.started > 0 && state.url ? state.url : null },
    entryUrl: function () { return state.started > 0 && state.url ? state.url.replace('/ping', '') + '/?t=tok' : null },
    start: async function () { state.started += 1; state.url = baseUrl + '/ping' },
    stop: async function () { state.stopped += 1; state.started = 0; state.url = null },
    status: function () { return { up: state.started > 0, detail: 'fake' } },
    _state: state,
  }
  return Object.assign(route, overrides || {})
}

const readyAuth = { providerSnapshot: function () { return { state: 'ready' } }, begin: async function () { return { providers: {} } } }
const fakeInstall = {
  planInstall: async function () { return { provider: 'cloudflare', supported: true, method: 'portable', url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe', asset: 'cloudflared-windows-amd64.exe', binary: process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared', dir: binDir, target: path.join(binDir, process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared'), sizeBytes: 20345678 } },
  installBinary: async function () { return { ok: true, path: path.join(binDir, 'cloudflared'), version: 'cloudflared version 2024.12.0', bytes: 20345678, from: 'stub', archive: null, installedAt: Date.now() } },
}
function service(options) {
  const opts = options || {}
  return createDeployService({
    config: normalizeConfig({}),
    logger: { info: function () {}, warn: function () {}, error: function () {} },
    routes: opts.routes || { get: function () { return opts.route || null }, list: function () { return opts.route ? [opts.route] : [] } },
    auth: opts.auth || readyAuth,
    binDir: binDir,
    install: opts.install || fakeInstall,
    detect: opts.detect || (async function () { return { found: false, path: null, version: '', origin: null } }),
    defaults: Object.assign({ probeAttempts: 2, probeIntervalMs: 50, probeTimeoutMs: 600, routeStartTimeoutMs: 400 }, opts.defaults || {}),
  })
}

// ---- 1. 白名单 / 资产 / 计划 -------------------------------------------------------
await check('planInstall 给出官方 GitHub 资产与目录', async function () {
  const plan = await planInstall({ provider: 'cloudflare', platform: 'win32', arch: 'x64', dir: binDir, head: false })
  assert.equal(plan.supported, true)
  assert.equal(plan.asset, 'cloudflared-windows-amd64.exe')
  assert.match(plan.url, /^https:\/\/github\.com\/cloudflare\/cloudflared\/releases\/latest\/download\//)
  assert.equal(plan.target, path.join(binDir, 'cloudflared.exe'))
  return plan.target
})

await check('白名单拒绝非官方域名', async function () {
  assert.throws(function () { assertOfficialUrl('https://evil.example.com/cloudflared.exe') }, function (error) { return error.code === 'INSTALL_HOST_DENIED' })
  return 'evil.example.com → INSTALL_HOST_DENIED'
})

await check('白名单拒绝 github.com 下的非 cloudflared 路径', async function () {
  assert.throws(function () { assertOfficialUrl('https://github.com/fatedier/frp/releases/latest/download/frpc') }, function (error) { return error.code === 'INSTALL_PATH_DENIED' })
  return 'fatedier/frp → INSTALL_PATH_DENIED'
})

await check('白名单拒绝明文 HTTP 与未知协议', async function () {
  assert.throws(function () { assertOfficialUrl('http://github.com/cloudflare/cloudflared/releases/x') }, function (error) { return error.code === 'INSTALL_BAD_URL' })
  assert.throws(function () { assertOfficialUrl('file:///etc/passwd') }, function (error) { return error.code === 'INSTALL_BAD_URL' })
  return 'http / file → INSTALL_BAD_URL'
})

await check('白名单放行官方 CDN 重定向目标', async function () {
  assertOfficialUrl('https://objects.githubusercontent.com/github-production-release-asset/abc?X-Amz-Signature=1')
  return 'objects.githubusercontent.com ok'
})

// ---- 2. 安装：确认 / 大小 / 可执行 / 落地 -----------------------------------------
const plan = { provider: 'cloudflare', supported: true, method: 'portable', url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-amd64', asset: 'cloudflared-linux-amd64', binary: platformBinary(), dir: binDir, target: path.join(binDir, platformBinary()), sizeBytes: null, minBytes: 512 }
function platformBinary() { return process.platform === 'win32' ? 'cloudflared.exe' : 'cloudflared' }

await check('未确认时绝不下载（INSTALL_CONFIRM_REQUIRED）', async function () {
  let downloaded = 0
  await assert.rejects(installBinary({ plan, confirm: false, download: async function () { downloaded += 1; return { buffer: Buffer.alloc(2048), bytes: 2048 } } }),
    function (error) { return error.code === 'INSTALL_CONFIRM_REQUIRED' })
  assert.equal(downloaded, 0)
  return 'download 调用 0 次'
})

await check('体积过小判为错误页（INSTALL_SIZE_INVALID）', async function () {
  await assert.rejects(installBinary({ plan, confirm: true, download: async function () { return { buffer: Buffer.from('<html>error</html>'), bytes: 19 } } }),
    function (error) { return error.code === 'INSTALL_SIZE_INVALID' })
  return '19B → INSTALL_SIZE_INVALID'
})

await check('跑不起来就删掉（INSTALL_NOT_EXECUTABLE）', async function () {
  const target = plan.target
  await assert.rejects(installBinary({ plan, confirm: true, download: async function () { return { buffer: Buffer.alloc(4096, 1), bytes: 4096 } }, verify: async function () { return { ok: false, detail: 'exit 1' } } }),
    function (error) { return error.code === 'INSTALL_NOT_EXECUTABLE' })
  assert.equal(fs.existsSync(target), false)
  return '文件已删除'
})

await check('确认 + 校验通过 → 落到 $DSH_HOME/bin 且可执行', async function () {
  const out = await installBinary({ plan, confirm: true, download: async function () { return { buffer: Buffer.alloc(8192, 7), bytes: 8192, finalUrl: plan.url } }, verify: async function () { return { ok: true, version: 'cloudflared version 2024.12.0' } } })
  assert.equal(out.ok, true)
  assert.equal(out.path, plan.target)
  assert.equal(fs.existsSync(out.path), true)
  assert.equal(fs.statSync(out.path).size, 8192)
  assert.match(out.version, /cloudflared/)
  return out.path
})

// ---- 3. 部署管线 ----------------------------------------------------------------
await check('未确认下载 → 返回可执行下一步而不是裸错误码', async function () {
  const svc = service({ route: fakeRoute(), install: { planInstall: fakeInstall.planInstall, installBinary: fakeInstall.installBinary } })
  const out = await svc.deploy('cloudflare', {})
  // 依赖探测会先在 PATH 里找 cloudflared；找不到才走安装确认
  if (out.ok === true) return '本机已有 cloudflared（PATH），跳过安装分支'
  assert.equal(out.code, 'INSTALL_CONFIRM_REQUIRED')
  assert.match(out.nextStep, /确认/)
  assert.equal(out.install.asset.length > 0, true)
  return out.nextStep.slice(0, 40)
})

await check('Tailscale 未安装 → 只给官方引导（不下载、不提权）', async function () {
  const svc = service({ route: fakeRoute({ id: 'tailnet-direct', title: 'Fake Tailscale' }) })
  const out = await svc.deploy('tailnet-direct', {})
  assert.equal(out.ok, false)
  assert.equal(out.code, 'INSTALL_GUIDE')
  assert.equal(out.install.method, 'guide')
  assert.match(out.install.url, /tailscale\.com/)
  assert.match(out.nextStep, /Tailscale/)
  return out.install.url
})

await check('一键部署成功 → 交付 url + 二维码 + stable + 加到主屏文案', async function () {
  const svc = service({ route: fakeRoute() })
  const out = await svc.deploy('cloudflare', { confirmDownload: true })
  assert.equal(out.ok, true)
  assert.match(out.url, /^http:\/\/127\.0\.0\.1:\d+\/\?t=tok$/)
  assert.match(String(out.qr.svg), /^<svg/)
  assert.match(String(out.qr.pngDataUrl), /^data:image\/png;base64,/)
  assert.equal(out.dependency.name, 'cloudflared')
  assert.equal(out.stable, false)
  assert.match(out.nextStep, /添加到主屏幕/)
  assert.equal(out.mode, 'quick')
  return out.url
})

await check('429 → 限流文案（等 1–2 分钟），不是裸错误码', async function () {
  const route = fakeRoute({ stop: async function () {}, start: async function () { this.enabled = function () { return true }; this.probeUrl = function () { return baseUrl + '/rate-limited/ping' }; this.entryUrl = function () { return baseUrl + '/?t=tok' }; this.status = function () { return { up: true, detail: 'fake' } } } })
  const svc = service({ route })
  const out = await svc.deploy('cloudflare', { confirmDownload: true })
  assert.equal(out.ok, false)
  assert.equal(out.code, 'RATE_LIMITED')
  assert.match(out.nextStep, /1–2 分钟|限流/)
  return out.nextStep
})

await check('启动超时 → ROUTE_TIMEOUT + 改 protocol=http2 的建议', async function () {
  const svc = service({ route: fakeRoute({ start: function () { return new Promise(function () {}) } }), defaults: { routeStartTimeoutMs: 150 } })
  const out = await svc.deploy('cloudflare', { confirmDownload: true })
  assert.equal(out.code, 'ROUTE_TIMEOUT')
  assert.match(out.nextStep, /http2/)
  return out.nextStep
})

await check('named tunnel 缺 cert.pem → 去授权（不走 quick）', async function () {
  const needsLogin = { providerSnapshot: function () { return { state: 'needs-login', authUrl: null } }, begin: async function () { return { providers: { cloudflare: { state: 'needs-login', authUrl: null } } } } }
  const svc = service({ route: fakeRoute(), auth: needsLogin })
  const out = await svc.deploy('cloudflare', { confirmDownload: true, hostname: 'dsh.example.com' })
  assert.equal(out.ok, false)
  assert.equal(out.code, 'CERT_MISSING')
  assert.match(out.nextStep, /授权/)
  return out.nextStep
})

await check('部署中取消 → DEPLOY_CANCELLED 且 job 清空、线路已停', async function () {
  let stopped = 0
  const route = fakeRoute({ start: async function () { await sleep(600); this._state.started = 1 } })
  const svc = service({ route, defaults: { routeStartTimeoutMs: 3000 } })
  const pending = svc.deploy('cloudflare', { confirmDownload: true })
  await sleep(120)
  const cancelled = await svc.cancel('cloudflare')
  assert.equal(cancelled.cancelled, true)
  assert.equal(Object.keys(svc.jobs()).length, 0)
  const out = await pending
  assert.equal(out.ok, false)
  assert.equal(out.code, 'DEPLOY_CANCELLED')
  return 'cancel ok'
})

await check('failureOf 对未知错误也能给出下一步', async function () {
  const verdict = failureOf('WHATEVER', { detail: 'HTTP 429 too many requests' })
  assert.equal(verdict.code, 'RATE_LIMITED')
  assert.equal(typeof verdict.nextStep, 'string')
  assert.equal(homeScreenGuide().text.indexOf('添加到主屏幕') > 0, true)
  return verdict.reasonCode
})

// ---- 4. HTTP API ---------------------------------------------------------------
await check('HTTP: GET/POST /api/access/deploy 与线路 payload 上的 deploy/failureCode', async function () {
  const route = fakeRoute()
  const registry = createRouteRegistry([route])
  const svc = service({ route, routes: registry })
  const config = normalizeConfig({})
  config.access.key = ''
  config.gateway.port = await freePort()
  const deployRef = { current: svc }
  const gateway = createGateway({
    config: config,
    logger: { info: function () {}, warn: function () {}, error: function () {} },
    routes: registry,
    keys: { source: 'test' },
    handoff: { sign: function () { return 'tok' }, verify: function () { return true } },
    dshCookie: 'dsh-auth-x=v1.y.z',
    selectFastest: async function () { return null },
    auth: { current: null },
    entries: { current: null },
    deploy: deployRef,
    stateDir: root,
  })
  await gateway.start()
  try {
    const empty = await request(gateway.port, 'GET', '/api/access/deploy')
    assert.equal(empty.status, 200)
    assert.equal(typeof empty.json.jobs, 'object')

    const planned = await request(gateway.port, 'GET', '/api/access/deploy/plan?route=cloudflare')
    assert.equal(planned.status, 200)
    assert.equal(planned.json.plan.routeId, 'cloudflare')

    const deployed = await request(gateway.port, 'POST', '/api/access/deploy', { route: 'cloudflare', confirmDownload: true })
    assert.equal(deployed.status, 200)
    assert.equal(deployed.json.ok, true)
    assert.match(String(deployed.json.qr.svg), /^<svg/)
    assert.equal(deployed.json.stable, false)

    const unsupported = await request(gateway.port, 'POST', '/api/access/deploy', { route: 'lan' })
    assert.equal(unsupported.json.code, 'DEPLOY_UNSUPPORTED')
    assert.match(String(unsupported.json.nextStep), /直接启用|frp/)

    const unknown = await request(gateway.port, 'POST', '/api/access/deploy', { route: 'nope' })
    assert.equal(unknown.status, 404)
    assert.equal(unknown.json.code, 'UNKNOWN_ROUTE')

    // 制造一次失败，再看 /api/access/routes 的 payload 是否带 failureCode
    await request(gateway.port, 'POST', '/api/access/deploy', { route: 'cloudflare', confirmDownload: true, hostname: 'x.example.com' })
    const routes = await request(gateway.port, 'GET', '/api/access/routes')
    assert.equal(routes.status, 200)
    const card = (routes.json.routes || []).find(function (item) { return item.id === 'cloudflare' })
    assert.ok(card, 'routes 里应该有一条 cloudflare')
    assert.equal(typeof card.failureCode, 'string')
    return 'HTTP 200/404 与 payload 注解都对'
  } finally {
    await gateway.stop()
  }
})

// ---- 汇总 ----------------------------------------------------------------------
probeServer.close()
try { fs.rmSync(root, { recursive: true, force: true }) } catch {}
const failed = results.filter(function (item) { return !item.ok })
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' passed\n')
if (failed.length) {
  for (const item of failed) process.stdout.write('FAILED: ' + item.name + ' — ' + item.detail + '\n')
  process.exit(1)
}
process.exit(0)

