// dsh-web-remote / test/live-smoke.mjs
// 可选冒烟：对着本机真实在跑的 DSH 走一遍（发现端口 → 现签 cookie → 注入 → 代理 → 门禁）。
// 只读操作，不写任何 DSH 数据。运行：node test/live-smoke.mjs

import assert from 'node:assert/strict'
import crypto from 'node:crypto'
import http from 'node:http'
import net from 'node:net'
import { createAccessConsole } from '../lib/index.js'

const KEY = 'smoke-' + crypto.randomBytes(8).toString('hex')
const REQUESTED_PORT = Number(process.env.SMOKE_PORT || 41790)
let PORT = REQUESTED_PORT

// 默认端口 41790 可能正被真正的插件实例占着（本机就是这样）。占用了就换一个空闲端口再起，
// 免得「冒烟脚本」因为别的东西在跑而红。
function freePort() {
  return new Promise(function (resolve) {
    const probe = net.createServer()
    probe.listen(0, '127.0.0.1', function () {
      const port = probe.address().port
      probe.close(function () { resolve(port) })
    })
  })
}

function get(port, pathname, headers) {
  return new Promise(function (resolve, reject) {
    const req = http.request({ host: '127.0.0.1', port: port, method: 'GET', path: pathname, headers: headers || {} }, function (res) {
      const chunks = []
      res.on('data', function (chunk) { chunks.push(chunk) })
      res.on('end', function () { resolve({ status: res.statusCode, headers: res.headers, body: Buffer.concat(chunks).toString('utf8') }) })
    })
    req.on('error', reject)
    req.end()
  })
}

const instance = createAccessConsole({
  plugin: { logLevel: 'info', singleInstance: false },
  gateway: { host: '127.0.0.1', port: PORT },
  dsh: { host: '127.0.0.1', port: null, probePath: '/', probeTimeoutMs: 800, refreshMs: 30000 },
  access: { key: KEY },
})

try {
  try {
    await instance.start()
  } catch (error) {
    if (!/EADDRINUSE/.test(String(error && error.code) + ' ' + String(error && error.message))) throw error
    PORT = await freePort()
    process.env.SMOKE_PORT = String(PORT)
    process.stdout.write('port ' + REQUESTED_PORT + ' 被占用，改用 ' + PORT + '\n')
    await instance.stop().catch(function () {})
    const retry = createAccessConsole({
      plugin: { logLevel: 'info', singleInstance: false },
      gateway: { host: '127.0.0.1', port: PORT },
      dsh: { host: '127.0.0.1', port: null, probePath: '/', probeTimeoutMs: 800, refreshMs: 30000 },
      access: { key: KEY },
    })
    await retry.start()
    Object.assign(instance, { gateway: retry.gateway, stop: retry.stop })
  }
  const target = instance.gateway.snapshot().target
  assert.ok(target.port > 0, '没有发现 DSH 端口：' + (target.error || 'unknown'))
  process.stdout.write('target = ' + target.authority + '\n')

  const ping = await get(PORT, '/ping')
  assert.equal(ping.status, 200)

  const denied = await get(PORT, '/')
  assert.equal(denied.status, 401)
  assert.match(denied.body, /输入访问钥匙/)

  const grant = await get(PORT, '/?k=' + KEY)
  assert.equal(grant.status, 302)
  const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]
  assert.match(cookie, /dsh_access=/)

  const page = await get(PORT, '/', { cookie: cookie })
  assert.equal(page.status, 200, '注入 cookie 后仍被拒：' + page.status)
  assert.match(String(page.headers['content-type']), /html/)
  process.stdout.write('index = ' + page.body.length + 'B, content-type=' + page.headers['content-type'] + '\n')

  const api = await get(PORT, '/api/access/routes', { cookie: cookie })
  assert.equal(api.status, 200)
  const payload = JSON.parse(api.body)
  process.stdout.write('routes = ' + payload.routes.map(function (r) { return r.id + ':' + (r.enabled ? 'on' : 'off') }).join(',') + '\n')
  process.stdout.write('LIVE_SMOKE_OK\n')
} finally {
  await instance.stop()
}

