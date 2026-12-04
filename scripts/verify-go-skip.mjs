#!/usr/bin/env node
// dsh-web-remote / scripts/verify-go-skip.mjs
// p25 F2 断言：/go 页面必须写明「哪些线路被跳过、为什么」。
// 两种状态各抓一次真 HTML：
//   A. cloudflared 缺失（cloudflare 线路 enabled=false，status.detail 含「未安装」）
//   B. 全部可用（两条都能探测到）→ 页面不得出现「已跳过」
// 运行：node scripts/verify-go-skip.mjs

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
function call(port, method, pathname, options) {
  const opts = options || {}
  return new Promise(function (resolve, reject) {
    const headers = Object.assign({}, opts.headers)
    if (opts.cookie) headers.cookie = opts.cookie
    const req = http.request({ host: '127.0.0.1', port, method, path: pathname, headers }, function (res) {
      const chunks = []
      res.on('data', function (c) { chunks.push(c) })
      res.on('end', function () {
        const text = Buffer.concat(chunks).toString('utf8')
        resolve({ status: res.statusCode, headers: res.headers, text })
      })
    })
    req.on('error', reject)
    req.end()
  })
}

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'dsh-go-skip-'))
fs.writeFileSync(path.join(home, '.credentials.yaml'),
  'client-connection/browser-session:\n  secret: "' + crypto.randomBytes(48).toString('base64url') + '"\n')
process.env.DSH_HOME = home

const dshPort = await freePort()
const upstream = http.createServer(function (req, res) { res.writeHead(200); res.end('dsh') })
await new Promise(function (resolve) { upstream.listen(dshPort, '127.0.0.1', resolve) })

const gwPort = await freePort()
const KEY = 'go-skip-' + crypto.randomBytes(8).toString('hex')
const instance = createAccessConsole({
  plugin: { logLevel: 'error', singleInstance: false },
  gateway: { host: '127.0.0.1', port: gwPort },
  dsh: { host: '127.0.0.1', port: dshPort, probePath: '/', probeTimeoutMs: 500, refreshMs: 30000 },
  access: { key: KEY },
  routes: { lan: { enabled: false, port: await freePort() } },
})
await instance.start()

// 一条「可用」线路：探测/入口都指向网关自己的 /ping
const available = {
  id: 'custom',
  title: '可用线路',
  enabled: function () { return true },
  probeUrl: function () { return 'http://127.0.0.1:' + gwPort + '/ping' },
  entryUrl: function () { return 'http://127.0.0.1:' + gwPort + '/?t=' + instance.handoff.sign('custom') },
  start: async function () {},
  stop: async function () {},
  status: function () { return { up: true, detail: 'custom ok' } },
}
// 模拟 cloudflared 缺失：enabled()=false，detail 写清「未安装」
const missing = {
  id: 'cloudflare',
  title: 'Cloudflare Quick Tunnel',
  enabled: function () { return false },
  probeUrl: function () { return null },
  entryUrl: function () { return null },
  start: async function () {},
  stop: async function () {},
  status: function () { return { up: false, detail: 'cloudflared 未安装' } },
}
// 清掉内置线路，让两种状态完全由本脚本控制（真机上内置线路的'未安装'也会被列出，属预期）。
for (const id of instance.routes.ids().slice()) instance.routes.remove(id)
instance.routes.add(available)
instance.routes.add(missing)

const grant = await call(gwPort, 'GET', '/?k=' + KEY)
const cookie = String(grant.headers['set-cookie'] || '').split(';')[0]

await check('A. cloudflared 缺失：/go 写清「已跳过：cloudflare（未安装）」', async function () {
  const res = await call(gwPort, 'GET', '/go', { cookie })
  if (res.status !== 200) throw new Error('status=' + res.status)
  if (res.text.indexOf('已跳过') < 0) throw new Error('页面没有「已跳过」字样')
  if (res.text.indexOf('cloudflare（未安装）') < 0) throw new Error('没有逐条列出 id+原因')
  if (res.text.indexOf('data-skipped="cloudflare:未安装"') < 0) throw new Error('缺 data-skipped 断言锚点')
  if (res.text.indexOf('trycloudflare') >= 0) throw new Error('失败线路不该给出死链接')
  if (res.text.indexOf('可用线路') < 0) throw new Error('可用线路不在手动列表里')
  return 'bytes=' + Buffer.byteLength(res.text) + ' skipped=cloudflare:未安装'
})

await check('A2. 页面仍是 200 + no-store，且候选数只算可用那条', async function () {
  const res = await call(gwPort, 'GET', '/go', { cookie })
  if (String(res.headers['cache-control'] || '').indexOf('no-store') < 0) throw new Error('cache-control=' + res.headers['cache-control'])
  if (res.text.indexOf('并行探测 1 条线路') < 0) throw new Error('候选数不对')
  return 'cache=no-store candidates=1'
})

// B：把缺失线路换成可用（模拟 cloudflared 装好、地址拿到）
instance.routes.remove('cloudflare')
instance.routes.add({
  id: 'cloudflare',
  title: 'Cloudflare Quick Tunnel',
  enabled: function () { return true },
  probeUrl: function () { return 'http://127.0.0.1:' + gwPort + '/ping' },
  entryUrl: function () { return 'http://127.0.0.1:' + gwPort + '/?t=' + instance.handoff.sign('cloudflare') },
  start: async function () {},
  stop: async function () {},
  status: function () { return { up: true, detail: 'tunnel ok' } },
})

await check('B. 全线路可用：页面不得出现「已跳过」', async function () {
  const res = await call(gwPort, 'GET', '/go', { cookie })
  if (res.status !== 200) throw new Error('status=' + res.status)
  if (res.text.indexOf('已跳过') >= 0) throw new Error('全都可用时不该出现「已跳过」')
  if (res.text.indexOf('id=skip') >= 0) throw new Error('不该渲染跳过段落')
  if (res.text.indexOf('并行探测 2 条线路') < 0) throw new Error('候选数应为 2')
  return 'bytes=' + Buffer.byteLength(res.text) + ' candidates=2'
})

try { await instance.stop() } catch {}
for (const timer of (instance.state && instance.state.timers) || []) { try { clearInterval(timer) } catch {} }
try { upstream.close() } catch {}

const failed = results.filter(function (r) { return !r.ok })
process.stdout.write('\nSUMMARY total=' + results.length + ' pass=' + (results.length - failed.length) + ' fail=' + failed.length + '\n')
process.exitCode = failed.length === 0 ? 0 : 1

