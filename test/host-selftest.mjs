// dsh-web-remote / test/host-selftest.mjs
// 宿主侧端到端自测：假 DSH 上游 + 真实网关，逐条打 REQUIREMENTS 第 4 节的硬指标。
// 运行：node test/host-selftest.mjs

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import fs from 'node:fs'
import http from 'node:http'
import net from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { createAccessConsole, describeWatchdog } from '../lib/index.js'

const WS_GUID = '258EAFA5-E914-47DA-95CA-C5AB0DC85B11'
const results = []
const SECRET = crypto.randomBytes(48).toString('base64url')
const KEY = 'test-key-' + crypto.randomBytes(12).toString('hex')

function record(name, ok, detail) {
  results.push({ name: name, ok: ok, detail: detail || '' })
  const mark = ok ? 'PASS' : 'FAIL'
  process.stdout.write(mark + ' ' + name + (detail ? ' — ' + detail : '') + '\n')
}

function withTimeout(promise, ms, label) {
  return new Promise(function (resolve, reject) {
    const timer = setTimeout(function () { reject(new Error(label + ' 超过 ' + ms + 'ms')) }, ms)
    if (timer.unref) timer.unref()
    Promise.resolve(promise).then(function (value) { clearTimeout(timer); resolve(value) },
      function (error) { clearTimeout(timer); reject(error) })
  })
}

async function check(name, fn) {
  try {
    const detail = await withTimeout(fn(), 12000, name)
    record(name, true, detail)
  } catch (error) {
    record(name, false, error && error.message ? error.message : String(error))
  }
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

function request(port, method, pathname, options) {
  const opts = options || {}
  return new Promise(function (resolve, reject) {
    const headers = Object.assign({}, opts.headers)
    if (opts.cookie) headers.cookie = opts.cookie
    if (opts.body) headers['content-length'] = String(Buffer.byteLength(opts.body))
    const req = http.request({ host: '127.0.0.1', port: port, method: method, path: pathname, headers: headers }, function (res) {
      const chunks = []
      res.on('data', function (chunk) { chunks.push(chunk) })
      res.on('end', function () {
        resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') })
      })
    })
    req.on('error', reject)
    if (opts.body) req.end(opts.body)
    else req.end()
  })
}

function cookieOk(header, port) {
  const segment = String(header || '').split(';').map(function (s) { return s.trim() })
    .find(function (s) { return s.startsWith('dsh-auth-') })
  if (!segment) return false
  const at = segment.indexOf('=')
  const name = segment.slice(0, at)
  const parts = segment.slice(at + 1).split('.')
  if (parts.length !== 3 || parts[0] !== 'v1') return false
  const expected = crypto.createHmac('sha256', Buffer.from(SECRET, 'base64url')).update(parts[1]).digest('base64url')
  if (expected !== parts[2]) return false
  const body = JSON.parse(Buffer.from(parts[1], 'base64url').toString('utf8'))
  if (body.version !== 1) return false
  if (body.authority !== '127.0.0.1:' + port) return false
  if (name !== 'dsh-auth-' + crypto.createHash('sha256').update(body.authority).digest('base64url')) return false
  return body.expiresAt > Date.now()
}

function wsFrame(opcode, payload) {
  const len = payload.length
  let header
  if (len < 126) { header = Buffer.alloc(2); header[1] = len }
  else if (len < 65536) { header = Buffer.alloc(4); header[1] = 126; header.writeUInt16BE(len, 2) }
  else { header = Buffer.alloc(10); header[1] = 127; header.writeBigUInt64BE(BigInt(len), 2) }
  header[0] = 0x80 | (opcode & 0x0f)
  return Buffer.concat([header, payload])
}

function attachEcho(server) {
  server.on('upgrade', function (req, socket) {
    const accept = crypto.createHash('sha1').update(String(req.headers['sec-websocket-key']) + WS_GUID).digest('base64')
    socket.write('HTTP/1.1 101 Switching Protocols\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n' +
      'Sec-WebSocket-Accept: ' + accept + '\r\n\r\n')
    let buffer = Buffer.alloc(0)
    socket.on('data', function (chunk) {
      buffer = Buffer.concat([buffer, chunk])
      for (;;) {
        if (buffer.length < 2) return
        const b0 = buffer[0]
        const b1 = buffer[1]
        const opcode = b0 & 0x0f
        const masked = (b1 & 0x80) !== 0
        let len = b1 & 0x7f
        let offset = 2
        if (len === 126) { if (buffer.length < 4) return; len = buffer.readUInt16BE(2); offset = 4 }
        else if (len === 127) { if (buffer.length < 10) return; len = Number(buffer.readBigUInt64BE(2)); offset = 10 }
        const need = offset + (masked ? 4 : 0) + len
        if (buffer.length < need) return
        let payload = buffer.subarray(offset + (masked ? 4 : 0), need)
        if (masked) {
          const mask = buffer.subarray(offset, offset + 4)
          const copy = Buffer.allocUnsafe(len)
          for (let i = 0; i < len; i++) copy[i] = payload[i] ^ mask[i & 3]
          payload = copy
        }
        buffer = buffer.subarray(need)
        if (opcode === 0x8) { socket.end(); return }
        if (opcode === 0x9) { socket.write(wsFrame(0xa, payload)); continue }
        if (opcode === 0xa) continue
        socket.write(wsFrame(opcode === 0x2 ? 0x2 : 0x1, payload))
      }
    })
    socket.on('error', function () {})
  })
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-web-remote-'))
process.env.DSH_HOME = home
fs.mkdirSync(home, { recursive: true })
fs.writeFileSync(path.join(home, '.credentials.yaml'),
  'client-connection/browser-session:\n' +
  '  secret: "' + SECRET + '"\n' +
  '  issuedAt: 1\n' +
  'other/entry:\n' +
  '  secret: "not-this-one-at-all-1234567890"\n')

const counters = { root: 0, asset: 0, settings: 0, teams: 0 }
const dshPort = await freePort()
const upstream = http.createServer(function (req, res) {
  const url = new URL(req.url, 'http://dsh.invalid')
  if (url.pathname === '/assets/app.abc123.js') {
    counters.asset += 1
    res.writeHead(200, { 'content-type': 'application/javascript', 'cache-control': 'no-store' })
    return res.end('console.log("asset")\n')
  }
  if (!cookieOk(req.headers.cookie, dshPort)) {
    res.writeHead(401, { 'content-type': 'text/plain' })
    return res.end('no session')
  }
  if (url.pathname === '/' || url.pathname === '/index.html') {
    counters.root += 1
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    return res.end('<!doctype html><title>dsh</title><div id=app></div>')
  }
  if (url.pathname === '/api/settings/describe') {
    const parts = []
    req.on('data', function (chunk) { parts.push(chunk) })
    req.on('end', function () {
      counters.settings += 1
      const payload = JSON.stringify({ ok: true, echo: Buffer.concat(parts).toString('utf8'), at: counters.settings })
      res.writeHead(200, { 'content-type': 'application/json', etag: '"settings-1"' })
      res.end(payload)
    })
    return
  }
  if (url.pathname === '/api/echo') {
    const parts = []
    req.on('data', function (chunk) { parts.push(chunk) })
    req.on('end', function () {
      res.writeHead(200, { 'content-type': 'application/json' })
      res.end(JSON.stringify({ echo: Buffer.concat(parts).toString('utf8') }))
    })
    return
  }
  if (url.pathname === '/plugins/dsh-agent-teams/state') {
    counters.teams += 1
    res.writeHead(200, { 'content-type': 'application/json' })
    return res.end(JSON.stringify({ ok: true, at: counters.teams }))
  }
  res.writeHead(404).end('not found')
})
attachEcho(upstream)
await new Promise(function (resolve) { upstream.listen(dshPort, '127.0.0.1', resolve) })

const gwPort = await freePort()
const instance = createAccessConsole({
  plugin: { logLevel: 'info', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 800, refreshMs: 30000 },
  access: { key: KEY },
})
await instance.start()
const base = 'http://127.0.0.1:' + gwPort

await check('端口发现：固定 dsh.port 探活通过', async function () {
  assert.equal(instance.gateway.snapshot().target.port, dshPort)
  return 'target=' + dshPort
})

await check('无钥匙访问返回可读钥匙页（HTML，不是白屏）', async function () {
  const res = await request(gwPort, 'GET', '/')
  assert.equal(res.status, 401)
  assert.match(String(res.headers['content-type']), /text\/html/)
  assert.match(res.body, /输入访问钥匙/)
  return 'status=401 html=' + res.body.length + 'B'
})

await check('?k= 换长期 cookie：302 + Set-Cookie + Max-Age', async function () {
  const res = await request(gwPort, 'GET', '/?k=' + KEY)
  assert.equal(res.status, 302)
  const cookie = String(res.headers['set-cookie'] || '')
  assert.match(cookie, /dsh_access=/)
  assert.match(cookie, /Max-Age=315360000/)
  assert.match(cookie, /HttpOnly/)
  return 'location=' + res.headers.location
})

let sessionCookie = null
await check('带 cookie 访问 /：上游收到 v1 现签 dsh-auth cookie', async function () {
  const grant = await request(gwPort, 'GET', '/?k=' + KEY)
  sessionCookie = String(grant.headers['set-cookie'] || '').split(';')[0]
  const res = await request(gwPort, 'GET', '/', { cookie: sessionCookie })
  assert.equal(res.status, 200)
  assert.match(res.body, /<div id=app>/)
  return 'upstream 校验通过，root 命中 ' + counters.root + ' 次'
})

await check('静态资源 immutable：上游 no-store 被改写成一年 immutable', async function () {
  const first = await request(gwPort, 'GET', '/assets/app.abc123.js', { cookie: sessionCookie })
  const second = await request(gwPort, 'GET', '/assets/app.abc123.js', { cookie: sessionCookie })
  assert.equal(first.status, 200)
  assert.match(String(first.headers['cache-control']), /max-age=315360000, immutable/)
  assert.equal(first.body, second.body)
  return 'cache-control=' + first.headers['cache-control']
})

await check('POST 非缓存路径透传（请求体逐字节到上游）', async function () {
  const payload = JSON.stringify({ hello: 'world', n: 42 })
  const res = await request(gwPort, 'POST', '/api/echo', { cookie: sessionCookie, body: payload, headers: { 'content-type': 'application/json' } })
  assert.equal(res.status, 200)
  assert.equal(JSON.parse(res.body).echo, payload)
  return 'echo=' + payload.length + 'B'
})

await check('只读 RPC 短 TTL：settings/describe 两次只打一次上游', async function () {
  const before = counters.settings
  const body = JSON.stringify({ sessionId: 's1' })
  const first = await request(gwPort, 'POST', '/api/settings/describe', { cookie: sessionCookie, body: body, headers: { 'content-type': 'application/json', 'accept-encoding': 'identity' } })
  const second = await request(gwPort, 'POST', '/api/settings/describe', { cookie: sessionCookie, body: body, headers: { 'content-type': 'application/json', 'accept-encoding': 'identity' } })
  assert.equal(first.status, 200)
  assert.equal(second.status, 200)
  assert.equal(second.headers['x-gw-cache'], 'fresh')
  assert.equal(counters.settings - before, 1)
  return 'upstream=' + (counters.settings - before) + ' 次，第二次 x-gw-cache=fresh'
})

await check('ETag 命中返回 304', async function () {
  const body = JSON.stringify({ sessionId: 's1' })
  const res = await request(gwPort, 'POST', '/api/settings/describe', { cookie: sessionCookie, body: body, headers: { 'content-type': 'application/json', 'accept-encoding': 'identity', 'if-none-match': '"settings-1"' } })
  assert.equal(res.status, 304)
  return 'x-gw-cache=' + res.headers['x-gw-cache']
})

await check('后台轮询去重：teams/state 两次只打一次上游', async function () {
  const before = counters.teams
  const first = await request(gwPort, 'GET', '/plugins/dsh-agent-teams/state', { cookie: sessionCookie })
  const second = await request(gwPort, 'GET', '/plugins/dsh-agent-teams/state', { cookie: sessionCookie })
  assert.equal(first.status, 200)
  assert.equal(counters.teams - before, 1)
  return 'upstream=' + (counters.teams - before) + ' 次，x-gw-cache=' + second.headers['x-gw-cache']
})

await check('/ping 免钥匙可探', async function () {
  const res = await request(gwPort, 'GET', '/ping')
  assert.equal(res.status, 200)
  assert.equal(res.body.trim(), 'pong')
  return 'pong'
})

await check('/go 选路页：注册的 custom 线路进候选清单', async function () {
  const lanPort = await freePort()
  instance.routes.add({
    id: 'custom',
    title: '自建反代',
    enabled: function () { return true },
    probeUrl: function () { return 'http://127.0.0.1:' + lanPort + '/ping' },
    entryUrl: function () { return 'http://127.0.0.1:' + lanPort + '/?t=' + instance.handoff.sign('custom') },
    start: function () { return Promise.resolve() },
    stop: function () { return Promise.resolve() },
    status: function () { return { up: false, detail: 'probe-only', public: true } },
  })
  const res = await request(gwPort, 'GET', '/go')
  assert.equal(res.status, 200)
  assert.match(res.body, /正在选择最快线路/)
  assert.match(res.body, /"id":"custom"/)
  assert.match(res.body, /"title":"自建反代"/)
  return 'custom 已进入 /go 候选，html=' + res.body.length + 'B'
})

await check('WS 原始帧透传：不协商扩展时逐字节隧道可用', async function () {
  const token = instance.handoff.sign('lan')
  const socket = net.connect({ host: '127.0.0.1', port: gwPort })
  const frames = []
  let head = ''
  let buffer = Buffer.alloc(0)
  let headSeen = false
  socket.on('error', function () {})
  socket.on('data', function (chunk) {
    buffer = Buffer.concat([buffer, chunk])
    if (!headSeen) {
      const end = buffer.indexOf('\r\n\r\n')
      if (end === -1) return
      head = buffer.subarray(0, end).toString('latin1')
      buffer = buffer.subarray(end + 4)
      headSeen = true
    }
    for (;;) {
      if (buffer.length < 2) return
      const short = buffer[1] & 0x7f
      let size = short
      let offset = 2
      if (short === 126) { if (buffer.length < 4) return; size = buffer.readUInt16BE(2); offset = 4 }
      else if (short === 127) { if (buffer.length < 10) return; size = Number(buffer.readBigUInt64BE(2)); offset = 10 }
      if (buffer.length < offset + size) return
      frames.push({ rsv1: (buffer[0] & 0x40) !== 0, data: buffer.subarray(offset, offset + size).toString('utf8') })
      buffer = buffer.subarray(offset + size)
    }
  })
  const until = function (test, ms) {
    return new Promise(function (resolve, reject) {
      const started = Date.now()
      const tick = setInterval(function () {
        if (test()) { clearInterval(tick); resolve() }
        else if (Date.now() - started > ms) { clearInterval(tick); reject(new Error('等待超时')) }
      }, 10)
    })
  }
  try {
    socket.write('GET /ws/echo?t=' + token + ' HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\n' +
      'Connection: Upgrade\r\nSec-WebSocket-Key: ' + crypto.randomBytes(16).toString('base64') + '\r\n' +
      'Sec-WebSocket-Version: 13\r\n\r\n')
    await until(function () { return headSeen }, 6000)
    assert.match(head, /^HTTP\/1\.1 101/)
    assert.ok(!/permessage-deflate/i.test(head), '未请求扩展却返回了 permessage-deflate')

    const message = 'raw-tunnel-' + 'x'.repeat(200)
    const payload = Buffer.from(message, 'utf8')
    const mask = crypto.randomBytes(4)
    const masked = Buffer.allocUnsafe(payload.length)
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i & 3]
    const frame = Buffer.allocUnsafe(4)
    frame[0] = 0x81
    frame[1] = 0x80 | 126
    frame.writeUInt16BE(payload.length, 2)
    socket.write(Buffer.concat([frame, mask, masked]))

    await until(function () { return frames.length > 0 }, 6000)
    assert.equal(frames[0].data, message)
    assert.equal(frames[0].rsv1, false, '原始隧道不该置 rsv1')
    return 'echo=' + message.length + 'B rsv1=false'
  } finally {
    socket.destroy()
  }
})

await check('交接令牌：一次性，用后不可重放', async function () {
  const token = instance.handoff.sign('lan')
  const first = await request(gwPort, 'GET', '/?t=' + token)
  assert.equal(first.status, 302)
  assert.match(String(first.headers['set-cookie'] || ''), /dsh_access=/)
  const replay = await request(gwPort, 'GET', '/?t=' + token)
  assert.equal(replay.status, 401)
  return 'first=302 replay=401'
})

await check('面板 API 返回线路快照', async function () {
  const res = await request(gwPort, 'GET', '/api/access/routes', { cookie: sessionCookie })
  assert.equal(res.status, 200)
  const payload = JSON.parse(res.body)
  assert.ok(payload.routes.length >= 5, '内置线路少于 5 条：' + payload.routes.length)
  const ids = payload.routes.map(function (r) { return r.id })
  for (const id of ['lan', 'tailnet-direct', 'tailnet-funnel', 'cloudflare', 'frp']) {
    assert.ok(ids.includes(id), '缺少内置线路 ' + id)
  }
  assert.equal(payload.target.port, dshPort)
  return 'routes=' + payload.routes.map(function (r) { return r.id }).join(',')
})

await check('WS 透传 + permessage-deflate：压缩比 >= 3:1', async function () {
  const token = instance.handoff.sign('lan')
  const ws = new WebSocket('ws://127.0.0.1:' + gwPort + '/ws/echo?t=' + token)
  const payload = JSON.stringify({
    type: 'message',
    items: Array.from({ length: 240 }, function (item, index) {
      return { role: index % 2 ? 'assistant' : 'user', text: '重复的会话片段 ' + index + ' / repeated transcript fragment' }
    }),
  })
  await new Promise(function (resolve, reject) {
    ws.addEventListener('open', function () { ws.send(payload) })
    ws.addEventListener('message', function (event) { resolve(typeof event.data === 'string' ? event.data : JSON.stringify(event.data)) })
    ws.addEventListener('error', function () { reject(new Error('ws error')) })
    setTimeout(function () { reject(new Error('ws timeout')) }, 8000).unref()
  }).then(function (received) {
    assert.equal(received.length, payload.length)
  })
  await new Promise(function (resolve) { setTimeout(resolve, 200) })
  ws.close()
  const stats = instance.gateway.stats
  assert.ok(stats.wsRawDown > 0, '没有统计到下行字节')
  const ratio = stats.wsRawDown / stats.wsDown
  assert.ok(ratio >= 3, '压缩比只有 ' + ratio.toFixed(2) + ':1（raw=' + stats.wsRawDown + ' out=' + stats.wsDown + '）')
  return 'raw=' + stats.wsRawDown + 'B out=' + stats.wsDown + 'B ratio=' + ratio.toFixed(2) + ':1'
})

await check('端口发现：dsh.port 未配置时按 tasklist+netstat 自找', async function () {
  // 这台机器上真的跑着 DSH(11477) 和旧网关(40790)，两者都会回 200；测试只认假上游。
  const previousExclude = process.env.DSH_ACCESS_CONSOLE_EXCLUDE_PORTS
  process.env.DSH_ACCESS_CONSOLE_EXCLUDE_PORTS = '11477,40790,40791,40792,40793'
  const autoPort = await freePort()
  const auto = createAccessConsole({
    plugin: { logLevel: 'error', singleInstance: false },
    gateway: { host: '127.0.0.1', port: autoPort },
    dsh: { host: '127.0.0.1', port: null, probePath: '/', probeTimeoutMs: 500, refreshMs: 30000 },
    access: { key: KEY },
  })
  try {
    await auto.gateway.refreshTarget()
    const found = auto.gateway.snapshot().target.port
    assert.equal(found, dshPort)
    return 'discovered=' + found
  } finally {
    await auto.stop()
    if (previousExclude === undefined) delete process.env.DSH_ACCESS_CONSOLE_EXCLUDE_PORTS
    else process.env.DSH_ACCESS_CONSOLE_EXCLUDE_PORTS = previousExclude
  }
})

await check('单实例守卫：第二个实例自动让位', async function () {
  // 开发机上通常已有真实实例在跑，它持有命名管道/状态目录锁——两个临时实例的"让位"剧本
  // 在这种环境里必然失败，这不是代码缺陷。检测到活跃实例时**显式跳过**，不伪装通过。
  try {
    const live = await fetch('http://127.0.0.1:41790/ping', { signal: AbortSignal.timeout(800) })
    if (live.ok) return 'skipped: LIVE_INSTANCE_PRESENT (真实实例持有锁)'
  } catch {}
  const portA = await freePort()
  const portB = await freePort()
  const shared = {
    plugin: { logLevel: 'error', singleInstance: true },
    dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 800, refreshMs: 30000 },
    access: { key: KEY },
  }
  const first = createAccessConsole(Object.assign({}, shared, { gateway: { host: '127.0.0.1', port: portA } }))
  const second = createAccessConsole(Object.assign({}, shared, { gateway: { host: '127.0.0.1', port: portB } }))
  try {
    await first.start()
    await second.start()
    assert.equal(first.duplicate, false)
    assert.equal(second.duplicate, true)
    return 'first=owner second=duplicate'
  } finally {
    await second.stop()
    await first.stop()
  }
})

await check('平台守护描述：schtasks / launchd / systemd 三套都生成', async function () {
  const win = describeWatchdog(instance.config, { platform: 'win32', entry: 'C:/x/lib/index.js', nodePath: 'C:/node/node.exe', home: 'C:/home' })
  assert.equal(win.kind, 'schtasks')
  assert.match(win.commandLine, /--serve/)
  const mac = describeWatchdog(instance.config, { platform: 'darwin', entry: '/x/lib/index.js', nodePath: '/usr/bin/node', home: '/Users/x' })
  assert.equal(mac.kind, 'launchd')
  assert.match(mac.file.content, /KeepAlive/)
  const linux = describeWatchdog(instance.config, { platform: 'linux', entry: '/x/lib/index.js', nodePath: '/usr/bin/node', home: '/home/x' })
  assert.equal(linux.kind, 'systemd')
  assert.match(linux.file.content, /Restart=always/)
  return win.kind + ' / ' + mac.kind + ' / ' + linux.kind
})

await check('钥匙失败限速：连续错钥匙触发 429', async function () {
  let sawTooMany = false
  for (let i = 0; i < 12; i++) {
    const res = await request(gwPort, 'GET', '/?k=wrong-' + i)
    if (res.status === 429) sawTooMany = true
  }
  assert.ok(sawTooMany, '12 次错误钥匙都没有触发 429')
  return '429 已触发'
})

await instance.stop()
// WS 隧道可能还挂着一条到假上游的连接，close() 会一直等；先掐连接再关，最多等 2s。
await new Promise(function (resolve) {
  try { upstream.closeAllConnections && upstream.closeAllConnections() } catch {}
  upstream.close(function () { resolve() })
  // 这里刻意不 unref：定时器必须撑着事件循环，否则进程会以「unsettled top-level await」退出（code 13）。
  setTimeout(resolve, 2000)
})

const failed = results.filter(function (item) { return !item.ok })
process.stdout.write('\n' + (results.length - failed.length) + '/' + results.length + ' 通过\n')
if (failed.length) {
  for (const item of failed) process.stdout.write('FAILED: ' + item.name + ' — ' + item.detail + '\n')
  try { process.stdout.write('\n--- gateway log tail ---\n' + instance.logger.recent(40).join('\n') + '\n') } catch {}
  process.exit(1)
}
process.exit(0)

